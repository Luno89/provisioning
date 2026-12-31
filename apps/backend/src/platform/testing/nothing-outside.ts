import net from 'node:net';
import { hostname } from 'node:os';
import { isOutside } from '../../../../../tests/lib/outside-address.js';
import { answeredByMsw, targetOf, where } from '../../../../../tests/tiers/connect-target.js';

const elsewhere = (host: string): boolean =>
  net.isIP(host) === 0 ? !(host === 'localhost' || host.endsWith('.localhost') || host === hostname()) : isOutside(host);

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(this: net.Socket, ...args: unknown[]): net.Socket {
  const target = targetOf(args);
  if (target.path !== undefined || answeredByMsw(this) || !elsewhere(target.host)) return Reflect.apply(realConnect, this, args) as net.Socket;
  const refused = Object.assign(new Error(`connect ECONNREFUSED ${where(target)}: this test reaches nothing outside this computer`), { code: 'ECONNREFUSED', syscall: 'connect' });
  process.nextTick(() => this.destroy(refused));
  return this;
} as never;
