export interface TemporalProbeResult {
  signed: string;
  unsigned: string;
  otherKey: string;
  plainText: string;
  internalFrontend: string;
}

export function temporalProbeScript(subject: string, temporalPod: string): string {
  return `import net from 'node:net';
import { readFileSync } from 'node:fs';
import { Client, Connection } from '@temporalio/client';
import { temporalToken } from '/app/apps/backend/src/platform/lib/temporal-auth.ts';
const address = (process.env.TEMPORAL_CONNECTION_ADDRESS ?? '').replace(/^https?:\\/\\//, '');
const ca = readFileSync(process.env.TEMPORAL_TLS_CA ?? '');
const namespace = process.env.TEMPORAL_NAMESPACE || 'default';
const grant = { subject: ${JSON.stringify(subject)}, namespace, role: 'read' };
const describe = (err) => {
  const cause = err && typeof err === 'object' && 'cause' in err && err.cause ? err.cause : err;
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
  const details = cause && typeof cause === 'object' && 'details' in cause ? cause.details : undefined;
  const message = err instanceof Error ? err.message : String(err);
  return [code !== undefined ? \`code=\${code}\` : '', details || message].filter(Boolean).join(': ');
};
const listing = async (options) => {
  try {
    const connection = await Connection.connect({ address, connectTimeout: '10s', ...options });
    for await (const _ of new Client({ connection, namespace }).workflow.list()) break;
    return 'allowed';
  } catch (err) { return \`refused (\${describe(err)})\`; }
};
const opens = (host, port) => new Promise((done) => {
  const socket = net.connect({ host, port, timeout: 5000 });
  const end = (said) => { socket.destroy(); done(said); };
  socket.once('connect', () => end('reached'));
  socket.once('timeout', () => end('no answer'));
  socket.once('error', (err) => end(err.code));
});
const said = {
  signed: await listing({ tls: { serverRootCACertificate: ca }, apiKey: temporalToken(process.env.TEMPORAL_KEY, grant) }),
  unsigned: await listing({ tls: { serverRootCACertificate: ca } }),
  otherKey: await listing({ tls: { serverRootCACertificate: ca }, apiKey: temporalToken('a-key-that-is-not-the-instances-'.padEnd(64, 'k'), grant) }),
  plainText: await listing({ tls: false, apiKey: temporalToken(process.env.TEMPORAL_KEY, grant) }),
  internalFrontend: await opens(${JSON.stringify(temporalPod)}, 7236),
};
console.log('TEMPORAL ' + JSON.stringify(said));
process.exit(0);`;
}

const TRANSPORT_FAILURE = /\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b|connect(?:ion)?\s+(?:timed?\s*out|before the deadline)/i;

export function temporalProbeProblems(result: TemporalProbeResult): string[] {
  const problems: string[] = [];
  if (result.signed !== 'allowed') problems.push(`Temporal did not allow a token signed by the instance's own key: ${result.signed}`);
  if (result.unsigned === 'allowed') problems.push('Temporal answered a call that carried no token');
  else if (TRANSPORT_FAILURE.test(result.unsigned)) problems.push(`the unsigned check could not reach Temporal: ${result.unsigned}`);
  if (result.otherKey === 'allowed') problems.push('Temporal answered a token signed by another key');
  else if (TRANSPORT_FAILURE.test(result.otherKey)) problems.push(`the wrong-key check could not reach Temporal: ${result.otherKey}`);
  if (result.plainText === 'allowed') problems.push('Temporal answered a connection without TLS');
  if (result.internalFrontend === 'reached') problems.push("another pod reached Temporal's internal frontend, which checks nothing");
  return problems;
}
