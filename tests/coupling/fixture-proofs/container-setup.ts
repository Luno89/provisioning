import { createServer, type AddressInfo } from 'node:net';
import { noteContainerEndpoint } from '@koala/provision/testing';

export default async function setup(): Promise<() => Promise<void>> {
  const server = createServer((socket) => socket.end());
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  noteContainerEndpoint(process.env, { host: '127.0.0.1', port });
  process.env.FIXTURE_CONTAINER_PORT = String(port);
  return () => new Promise<void>((closed) => server.close(() => closed()));
}
