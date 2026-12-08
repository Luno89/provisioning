import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface ServingCertificate {
  cert: string;
  key: string;
}

export interface TestCertificates extends ServingCertificate {
  ca: string;
  caPath: string;
  serverName: string;
}

const SERVER_NAME = 'koala-temporal';

export function makeCertificates(): TestCertificates {
  const dir = mkdtempSync(join(tmpdir(), 'koala-agent-temporal-tls-'));
  const openssl = (args: string[]): void => { execFileSync('openssl', args, { stdio: 'ignore' }); };
  openssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', join(dir, 'ca.key')]);
  openssl(['req', '-x509', '-new', '-key', join(dir, 'ca.key'), '-sha256', '-days', '1', '-subj', '/CN=Koala test CA', '-out', join(dir, 'ca.crt')]);
  openssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', join(dir, 'server.key')]);
  openssl(['req', '-new', '-key', join(dir, 'server.key'), '-subj', `/CN=${SERVER_NAME}`, '-out', join(dir, 'server.csr')]);
  writeFileSync(join(dir, 'ext'), `subjectAltName=DNS:${SERVER_NAME}\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature\n`);
  openssl(['x509', '-req', '-in', join(dir, 'server.csr'), '-CA', join(dir, 'ca.crt'), '-CAkey', join(dir, 'ca.key'), '-CAcreateserial', '-CAserial', join(dir, 'ca.srl'), '-days', '1', '-sha256', '-extfile', join(dir, 'ext'), '-out', join(dir, 'server.crt')]);
  return { ca: readFileSync(join(dir, 'ca.crt'), 'utf8'), caPath: join(dir, 'ca.crt'), cert: readFileSync(join(dir, 'server.crt'), 'utf8'), key: readFileSync(join(dir, 'server.key'), 'utf8'), serverName: SERVER_NAME };
}
