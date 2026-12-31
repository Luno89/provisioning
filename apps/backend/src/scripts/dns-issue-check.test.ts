import { testAppSigningKey, testIdentityKey, testKeyEnv } from '../platform/testing/keys.js';
import { describe, expect, it } from 'vitest';
import { challengeNameIn, checkWildcardIn, CredentialService, DnsProviders } from '../infrastructure/index.js';
import { fakePorkbun } from '../infrastructure/services/dns/fake-dns.js';
import { loadKeys } from '../platform/lib/keys.js';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import type { UserMetadata } from '../platform/lib/types.js';
import { dnsIssueCheck, type DnsIssueCheckDeps } from './dns-issue-check.js';

const env = { ROLE: 'root', ...testKeyEnv('dns-issue-check'), ROOT_IDENTITY_KEY: testIdentityKey() , ROOT_APP_SIGNING_KEY: testAppSigningKey()};
const ZONE = 'koala.test';
const PINNED_CADDY = `ghcr.io/luno89/nowrinkles/caddy:2.10.2-0123456789ab@sha256:${'c'.repeat(64)}`;

async function operatorWithPorkbun(stored: 'stored' | 'none' = 'stored', nameservers = ['curitiba.ns.porkbun.com']) {
  const db = memoryDatabase();
  await db.accounts.saveUser({ id: 'op', email: 'op@example.com', roles: ['operator'], createdAt: 't', twoFactorEnabled: false, emailVerified: true } as UserMetadata);
  const fake = fakePorkbun([ZONE]);
  if (stored === 'stored') await new CredentialService(db, loadKeys(env).data).saveCredentials('op', 'porkbun' as never, fake.good);
  const dns = new DnsProviders(fake.fetch, async () => nameservers);
  return { db, dns, zone: await dns.zone('porkbun', fake.good, ZONE) };
}

const neverIssued: DnsIssueCheckDeps['issue'] = async () => { throw new Error('nothing should have been asked of Caddy'); };

describe('npm run dns:issue-check', () => {
  it('has a staging certificate issued over the zone\'s provider, removes every challenge it finds, and checks the rest of the zone is as it was', async () => {
    const { db, dns, zone } = await operatorWithPorkbun();
    await zone.create({ type: 'A', name: `app.${ZONE}`, content: '203.0.113.7' });
    await zone.create({ type: 'TXT', name: challengeNameIn(ZONE), content: 'left by an earlier check' });

    const asked: string[] = [];
    const said: string[] = [];
    const passed = await dnsIssueCheck([ZONE], {
      dns, db, env, log: (line) => said.push(line), image: PINNED_CADDY,
      issue: async (request) => {
        asked.push(request.image);
        await zone.create({ type: 'TXT', name: challengeNameIn(request.zone), content: 'token-from-caddy' });
        return {
          obtained: true, issuer: 'acme-staging-v02', cleanupErrors: [], logNamedSecret: false,
          certificate: { names: [checkWildcardIn(request.zone)], issuer: '(STAGING) Pretend Pear R3', validFrom: new Date(Date.now() - 60_000), validTo: new Date(Date.now() + 86_400_000) },
        };
      },
    });

    expect(passed).toBe(true);
    expect(asked).toEqual([PINNED_CADDY]);
    expect(said).toEqual(expect.arrayContaining([
      `  removed 1 TXT ${challengeNameIn(ZONE)} left by an earlier check`,
      '  ✓ issued',
      `  ! Caddy left 1 TXT ${challengeNameIn(ZONE)}; removed it, the zone's API now lists none`,
      '  ✓ the zone\'s 1 records are as they were',
      '  ✓ Caddy\'s log named no credential',
    ]));
    expect((await zone.all()).map((record) => `${record.type} ${record.name}`)).toEqual([`A app.${ZONE}`]);
  });

  it('fails a zone whose certificate is not the one asked for, and refuses to run with no zone', async () => {
    const { db, dns } = await operatorWithPorkbun();
    const said: string[] = [];
    const passed = await dnsIssueCheck([ZONE], {
      dns, db, env, log: (line) => said.push(line), image: PINNED_CADDY,
      issue: async () => ({ obtained: true, cleanupErrors: [], logNamedSecret: false, certificate: { names: ['koala.test'], issuer: 'Real CA', validFrom: new Date(), validTo: new Date(Date.now() + 86_400_000) } }),
    });
    expect(passed).toBe(false);
    expect(said.find((line) => line.includes('✗ issued, but'))).toMatch(/names koala\.test.*not Let's Encrypt's staging service/);
    await expect(dnsIssueCheck([], { dns, db, env, log: () => undefined, image: PINNED_CADDY, issue: neverIssued })).rejects.toThrow(/usage: npm run dns:issue-check/);
  });

  it('fails a zone Caddy got no certificate for, or whose log named a credential', async () => {
    const { db, dns } = await operatorWithPorkbun();
    const said: string[] = [];
    expect(await dnsIssueCheck([ZONE], { dns, db, env, log: (line) => said.push(line), image: PINNED_CADDY, issue: async () => ({ obtained: false, why: 'DNS problem: NXDOMAIN', cleanupErrors: [], logNamedSecret: true }) })).toBe(false);
    expect(said).toEqual(expect.arrayContaining(['  ✗ not issued: DNS problem: NXDOMAIN', '  ✗ Caddy\'s log named a credential (not shown)']));
  });

  it('fails, asking nothing of Caddy, a zone with no provider it knows or with no credentials stored for it', async () => {
    const unknown = await operatorWithPorkbun('stored', ['ns1.elsewhere.example']);
    const told: string[] = [];
    expect(await dnsIssueCheck([ZONE], { dns: unknown.dns, db: unknown.db, env, log: (line) => told.push(line), image: PINNED_CADDY, issue: neverIssued })).toBe(false);
    expect(told.filter((line) => line.startsWith('  ✗ '))).toHaveLength(1);
    expect(told.some((line) => line.includes('provider:') || line.includes('nothing should have been asked'))).toBe(false);
    const said: string[] = [];
    const bare = await operatorWithPorkbun('none');
    expect(await dnsIssueCheck([ZONE], { dns: bare.dns, db: bare.db, env, log: (line) => said.push(line), image: PINNED_CADDY, issue: neverIssued })).toBe(false);
    expect(said).toContainEqual(expect.stringMatching(/^ {2}✗ no Porkbun DNS credentials are stored under Settings › Connections\./));
  });

  it('refuses to run on a box with no operator unless told whose credentials to use', async () => {
    const { dns } = await operatorWithPorkbun();
    await expect(dnsIssueCheck([ZONE], { dns, db: memoryDatabase(), env, log: () => undefined, image: PINNED_CADDY, issue: neverIssued })).rejects.toThrow('no operator on this box; pass --owner <id>');
  });
});
