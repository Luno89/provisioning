import { connect } from 'node:net';
import { Connection, type ConnectionOptions } from '@temporalio/client';
import { failureOf } from '../src/failures.js';
import { untilFound, waiting } from '../src/probed.js';
import { Hopeless } from '../src/until.js';

function listenedOn(address: string): Promise<void> {
  const { hostname, port } = new URL(`tcp://${address}`);
  return new Promise((there, failed) => {
    const asked = connect(Number(port), hostname);
    asked.once('connect', () => { asked.destroy(); there(); });
    asked.once('error', (err: NodeJS.ErrnoException) => failed(err.code === 'ECONNREFUSED' ? new Hopeless(`nothing listens on ${address}, so this Temporal is gone`) : err));
  });
}

export async function connected<T extends object>(address: string, connecting: () => Promise<T>): Promise<T> {
  const answer = await untilFound(`Temporal at ${address} to answer this test's connection`, async () => {
    await listenedOn(address);
    return connecting().then((connection) => ({ connection }), (refusal: unknown) => {
      const { kind, reason } = failureOf(refusal);
      return kind === 'temporary' ? waiting(reason) : { refusal };
    });
  });
  if ('refusal' in answer) throw answer.refusal;
  return answer.connection;
}

export const connectionTo = (address: string, options: Omit<ConnectionOptions, 'address'> = {}): Promise<Connection> =>
  connected(address, () => Connection.connect({ ...options, address }));
