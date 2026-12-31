import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { isContainerEndpoint } from '@koala/provision/testing/container-endpoints';
import { answeredByMsw, targetOf } from '../tiers/connect-target.js';
import { programOf } from '../tiers/guard.js';
import { beforeEachCall } from '../tiers/keep-real-properties.js';
import type { Reached } from './collect.js';

export interface ReachWatch { taken(): Reached }

const WATCH = Symbol.for('koala.coupling.reach');
const PROGRAMS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const;

function startWatching(): ReachWatch {
  const programs = new Set<string>();
  let connected = false;
  let listened = false;
  let container = false;
  const realConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function connect(this: net.Socket, ...args: unknown[]): net.Socket {
    const socket = Reflect.apply(realConnect, this, args) as net.Socket;
    if (!answeredByMsw(this)) {
      connected = true;
      const target = targetOf(args);
      if (target.path === undefined && isContainerEndpoint(process.env, target)) container = true;
    }
    return socket;
  } as never;
  const realListen = net.Server.prototype.listen;
  net.Server.prototype.listen = function listen(this: net.Server, ...args: unknown[]): net.Server {
    const server = Reflect.apply(realListen, this, args) as net.Server;
    listened = true;
    return server;
  } as never;
  for (const name of PROGRAMS) {
    const real = childProcess[name] as (...args: unknown[]) => unknown;
    (childProcess as unknown as Record<string, unknown>)[name] = beforeEachCall(real, (command, ...rest) => { programs.add(programOf(command, rest[0])); });
  }
  syncBuiltinESMExports();
  return {
    taken() {
      const reached = { programs: [...programs].sort(), connected, listened, container };
      programs.clear();
      connected = false;
      listened = false;
      container = false;
      return reached;
    },
  };
}

export function watchReach(): ReachWatch {
  const held = globalThis as unknown as Record<symbol, ReachWatch | undefined>;
  held[WATCH] ??= startWatching();
  return held[WATCH];
}
