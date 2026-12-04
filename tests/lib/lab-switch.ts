import net from 'node:net';

export function framesFrom(rest: Buffer, chunk: Buffer): { frames: Buffer[]; rest: Buffer } {
  let held = rest.length ? Buffer.concat([rest, chunk]) : chunk;
  const frames: Buffer[] = [];
  while (held.length >= 4) {
    const size = 4 + held.readUInt32BE(0);
    if (held.length < size) break;
    frames.push(held.subarray(0, size));
    held = held.subarray(size);
  }
  return { frames, rest: Buffer.from(held) };
}

export interface LabSwitch { port: number; connected: () => number; close: () => Promise<void> }

export function startLabSwitch(): Promise<LabSwitch> {
  const ports = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    ports.add(socket);
    let rest: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      const read = framesFrom(rest, chunk);
      rest = read.rest;
      for (const frame of read.frames) for (const other of ports) if (other !== socket) other.write(frame);
    });
    socket.on('close', () => { ports.delete(socket); });
    socket.on('error', () => { ports.delete(socket); });
  });
  server.unref();
  return new Promise((done, failed) => {
    server.once('error', failed);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') { failed(new Error('the lab switch has no port')); return; }
      done({
        port: address.port,
        connected: () => ports.size,
        close: () => new Promise<void>((closed) => { for (const socket of ports) socket.destroy(); server.close(() => closed()); }),
      });
    });
  });
}
