import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { credentialsFromEnv, dnsProviderNamed, DnsProviders } from '../../apps/backend/src/infrastructure/index.js';
import { readEnvFile } from './root-env.js';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const [domain, ingressDomain, ip] = process.argv.slice(2);
const env: Record<string, string | undefined> = { ...readEnvFile(process.env.COMPOSE_ENV ?? join(REPO, '.env')), ...process.env };
if (!domain || !ingressDomain || !ip) {
  console.error('usage: tsx root-records.ts <domain> <people\'s domain> <public ip>   (each zone\'s DNS provider credentials in the env or root\'s .env; DOMAIN_DNS and INGRESS_DNS where nameservers do not name the provider)');
  process.exit(2);
}

async function main(): Promise<void> {
  const dns = new DnsProviders();
  const providerOf = async (zone: string, setting: string): Promise<string> => {
    const named = env[setting];
    if (named) return named;
    const found = await dns.detect(zone);
    if (!found.provider) throw new Error(`${found.problem ?? `Koala cannot tell who serves ${zone}'s DNS`}; set ${setting} to its DNS provider`);
    return found.provider;
  };
  const providers = { domain: await providerOf(domain!, 'DOMAIN_DNS'), ingress: await providerOf(ingressDomain!, 'INGRESS_DNS') };
  const { lines, refused } = await dns.pointRoot({
    domain: domain!, ingressDomain: ingressDomain!, ip: ip!, providers,
    credentialsOf: async (provider) => {
      const described = dnsProviderNamed(provider);
      const credentials = credentialsFromEnv(described, env);
      if (!credentials) throw new Error(`${described.label} credentials are not set: ${described.credential.filter((field) => !field.optional).map((field) => field.env).join(', ')}`);
      return credentials;
    },
  });
  for (const line of lines) console.log(`  ${line.includes('left as it is') ? '✗' : '✓'} ${line}`);
  if (refused.length) {
    console.error(`  ✗ Koala does not change a record it did not make. Point ${refused.length === 1 ? 'that name' : 'those names'} at ${ip} (DNS only) or delete ${refused.length === 1 ? 'it' : 'them'}, then run this again.`);
    process.exit(1);
  }
}

main().catch((err: Error) => {
  console.error(`  ✗ ${err.message}`);
  process.exit(1);
});
