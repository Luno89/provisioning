import { describe, expect, it } from 'vitest';
import { CredentialService, DnsProviders } from '../infrastructure/index.js';
import { fakePorkbun } from '../infrastructure/services/dns/fake-dns.js';
import { loadKeys } from '../platform/lib/keys.js';
import { testAppSigningKey, testIdentityKey, testKeyEnv } from '../platform/testing/keys.js';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { dnsCheck } from './dns-check.js';

const env = { ROLE: 'root', ...testKeyEnv('dns-check-unit'), ROOT_IDENTITY_KEY: testIdentityKey(), ROOT_APP_SIGNING_KEY: testAppSigningKey() };

async function root(people: string[] = ['op']) {
  const db = memoryDatabase();
  for (const id of people) await db.accounts.saveUser({ id, email: `${id}@example.com`, roles: id === 'op' ? ['operator'] : [], createdAt: 't', twoFactorEnabled: false, emailVerified: true });
  const fake = fakePorkbun(['koala.test']);
  const dns = new DnsProviders(fake.fetch, async (zone) => (zone === 'koala.test' ? ['curitiba.ns.porkbun.com'] : ['ns1.example.net']));
  const store = (owner: string) => new CredentialService(db, loadKeys(env).data).saveCredentials(owner, 'porkbun' as never, fake.good);
  const said: string[] = [];
  const check = (...args: string[]) => dnsCheck(args, { dns, db, env, log: (line) => said.push(line) });
  const zone = await dns.zone('porkbun', fake.good, 'koala.test');
  return { check, said, store, zone };
}

describe('npm run dns:check', () => {
  it('lists a zone\'s records by name then kind, read with the operator\'s stored credentials', async () => {
    const { check, said, store, zone } = await root();
    await store('op');
    await zone.create({ type: 'TXT', name: 'app.koala.test', content: 'hello' });
    await zone.create({ type: 'A', name: 'mail.koala.test', content: '203.0.113.8' });
    await zone.create({ type: 'A', name: 'app.koala.test', content: '203.0.113.7' });
    expect(await check('koala.test')).toBe(true);
    expect(said).toEqual([
      'koala.test: nameservers curitiba.ns.porkbun.com',
      '  ✓ served by Porkbun DNS; 3 records:',
      '    A     app.koala.test  203.0.113.7',
      '    TXT   app.koala.test  hello',
      '    A     mail.koala.test  203.0.113.8',
    ]);
  });

  it('fails and says why for a zone nobody known serves and one the provider does not hold, and still checks the next', async () => {
    const { check, said, store } = await root();
    await store('op');
    expect(await check('other.test', '--provider', 'porkbun', 'koala.test')).toBe(false);
    expect(said[1]).toMatch(/^ {2}✗ /);
    expect(said.slice(2)).toEqual(['koala.test: nameservers curitiba.ns.porkbun.com', '  ✓ served by Porkbun DNS; 0 records:']);
    said.length = 0;
    expect(await check('other.test')).toBe(false);
    expect(said).toEqual(['other.test: nameservers ns1.example.net', expect.stringMatching(/^ {2}✗ .+/)]);
  });

  it('says where the provider\'s credentials go when none are stored for whoever it is run for', async () => {
    const { check, said, store } = await root();
    await store('op');
    expect(await check('koala.test', '--owner', 'someone')).toBe(false);
    expect(said[1]).toMatch(/^ {2}✗ served by Porkbun DNS, and no Porkbun DNS credentials are stored under Settings › Connections\. /);
  });

  it('refuses to run with no zone, or with no operator to read credentials of', async () => {
    await expect((await root()).check()).rejects.toThrow(/usage: npm run dns:check/);
    await expect((await root(['ann'])).check('koala.test')).rejects.toThrow('no operator on this box; pass --owner <id>');
  });
});
