import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('../..', import.meta.url));

export function devCheckout(): string {
  const common = execFileSync('git', ['-C', HERE, 'rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim();
  return dirname(resolve(HERE, common));
}

export const devFile = (path: string): string => {
  const own = join(HERE, path);
  return existsSync(own) ? own : join(devCheckout(), path);
};

export function devTemporalCaFile(): string {
  const tls = devFile('apps/backend/data/temporal-tls');
  if (!existsSync(`${tls}/ca.crt`)) throw new Error(`the dev stack's Temporal has no certificate at ${tls}: run npm run dev, which makes it`);
  return `${tls}/ca.crt`;
}

export function devTemporalCa(): string[] {
  return ['-v', `${devTemporalCaFile()}:/etc/koala/temporal-tls/ca.crt:ro`, '-e', 'TEMPORAL_TLS_CA=/etc/koala/temporal-tls/ca.crt'];
}

export function devGatewayTls(): string[] {
  const tls = devFile('apps/backend/data/temporal-tls');
  for (const file of ['server.crt', 'server.key']) {
    if (!existsSync(`${tls}/${file}`)) throw new Error(`the dev stack's Temporal has no ${file} at ${tls} for the machine gateway to serve TLS with: run npm run dev, which makes it`);
  }
  return [
    '-v', `${tls}/server.crt:/etc/koala/machine-gateway-tls/tls.crt:ro`, '-e', 'MACHINE_GATEWAY_TLS_CERT=/etc/koala/machine-gateway-tls/tls.crt',
    '-v', `${tls}/server.key:/etc/koala/machine-gateway-tls/tls.key:ro`, '-e', 'MACHINE_GATEWAY_TLS_KEY=/etc/koala/machine-gateway-tls/tls.key',
  ];
}
