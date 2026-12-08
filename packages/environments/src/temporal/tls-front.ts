import net from 'node:net';
import tls from 'node:tls';

export interface ServingCertificate {
  cert: string;
  key: string;
}

export interface TlsFront {
  address: string;
  close(): Promise<void>;
}

export function tlsInFrontOf(address: string, certificate: ServingCertificate, port: number): Promise<TlsFront> {
  const behind = Number(address.slice(address.lastIndexOf(':') + 1));
  const open = new Set<net.Socket>();
  const server = tls.createServer({ key: certificate.key, cert: certificate.cert, ALPNProtocols: ['h2'] }, (secured) => {
    const plain = net.connect(behind, '127.0.0.1');
    open.add(secured);
    open.add(plain);
    secured.pipe(plain).pipe(secured);
    const end = (): void => { secured.destroy(); plain.destroy(); open.delete(secured); open.delete(plain); };
    secured.on('error', end);
    plain.on('error', end);
    secured.on('close', end);
    plain.on('close', end);
  });
  return new Promise((ready, failed) => {
    server.once('error', failed);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', failed);
      ready({
        address: `127.0.0.1:${(server.address() as net.AddressInfo).port}`,
        close: () => new Promise<void>((done) => {
          server.close(() => done());
          for (const socket of open) socket.destroy();
        }),
      });
    });
  });
}
