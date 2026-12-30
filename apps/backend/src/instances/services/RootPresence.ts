import { io, type ManagerOptions, type Socket, type SocketOptions } from 'socket.io-client';
import { HOME_PAGE } from '@koala/engine-core/web-pages';
import { PRESENCE_NAMESPACE, PRESENCE_RENEW, PRESENCE_RETRY_MS, PRESENCE_TOKEN, graceLeftMs, isDown, nextReach, rootReachPush, type Heard, type Reach } from '../lib/instance-watch.js';

export interface RootReachView {
  rootUrl: string;
  reachable: boolean;
  down: boolean;
  unreachableSince?: string | undefined;
  lastSeenAt?: string | undefined;
}

export type PresenceConnect = (url: string, options: Partial<ManagerOptions & SocketOptions>) => Socket;

export interface RootPresenceDeps {
  rootUrl: string;
  instanceId: string;
  ownerId: string;
  token: () => Promise<string>;
  tell: (ownerId: string, message: { title: string; body: string; path: string; tag: string }) => Promise<unknown>;
  afterMs: number;
  retryMs?: number | undefined;
  connect?: PresenceConnect | undefined;
  heard?: Readonly<Record<string, Heard>> | undefined;
  now?: () => Date;
  log?: (message: string) => void;
  dependency?: { wentDown(dependency: 'root', reason: string, since: string): void; answered(dependency: 'root'): void } | undefined;
}

export const presenceUrl = (rootUrl: string): string => `${rootUrl.replace(/\/+$/, '')}${PRESENCE_NAMESPACE}`;

export class RootPresence {
  private reach: Reach | undefined;
  private socket: Socket | undefined;
  private timer: NodeJS.Timeout | undefined;
  private retry: NodeJS.Timeout | undefined;
  private refusal: string | undefined;

  constructor(private readonly deps: RootPresenceDeps) {}

  start(): void {
    if (this.socket) return;
    this.reachIs(nextReach(undefined, false, this.now(), this.deps.afterMs).reach);
    this.schedule();
    const socket = (this.deps.connect ?? io)(presenceUrl(this.deps.rootUrl), {
      transports: ['websocket'],
      reconnectionDelayMax: this.retryMs(),
      auth: (send) => {
        this.deps.token().then(
          (token) => send({ instanceId: this.deps.instanceId, token }),
          (err: Error) => {
            this.say(`a token for root could not be had: ${err.message}`);
            socket.disconnect();
            this.again();
          },
        );
      },
    });
    this.socket = socket;
    socket.onAny((event: string, said?: unknown) => this.deps.heard?.[event]?.(said));
    socket.on(PRESENCE_RENEW, () => {
      this.deps.token().then(
        (token) => { socket.emit(PRESENCE_TOKEN, token); },
        (err: Error) => { this.say(`root asked for a fresh token, and none could be had: ${err.message}`); },
      );
    });
    socket.on('connect', () => {
      this.arrived();
      this.deps.heard?.connect?.();
    });
    socket.on('disconnect', (reason) => {
      this.left();
      if (reason === 'io server disconnect') this.again();
    });
    socket.on('connect_error', (err) => {
      if (!socket.active) {
        this.say(`root refused this instance's connection: ${err.message}`);
        this.again();
      }
    });
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.retry) clearTimeout(this.retry);
    this.timer = undefined;
    this.retry = undefined;
    this.socket?.close();
    this.socket = undefined;
  }

  connected(): boolean {
    return this.socket?.connected === true;
  }

  view(): RootReachView {
    return {
      rootUrl: this.deps.rootUrl,
      reachable: this.reach?.reachable ?? true,
      down: isDown(this.reach),
      ...(this.reach?.unreachableSince ? { unreachableSince: this.reach.unreachableSince } : {}),
      ...(this.reach?.lastSeenAt ? { lastSeenAt: this.reach.lastSeenAt } : {}),
    };
  }

  private arrived(): void {
    this.refusal = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const { reach, tell } = nextReach(this.reach, true, this.now(), this.deps.afterMs);
    this.reachIs(reach);
    if (tell) this.tellOwner(tell);
  }

  private left(): void {
    this.reachIs(nextReach(this.reach, false, this.now(), this.deps.afterMs).reach);
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const wait = graceLeftMs(this.reach, this.now(), this.deps.afterMs);
    if (wait === undefined) return;
    this.timer = setTimeout(() => this.judge(), wait);
    this.timer.unref();
  }

  private judge(): void {
    this.timer = undefined;
    if (this.connected()) return;
    const { reach, tell } = nextReach(this.reach, false, this.now(), this.deps.afterMs);
    this.reachIs(reach);
    if (tell) this.tellOwner(tell);
    else this.schedule();
  }

  private reachIs(reach: Reach): void {
    this.reach = reach;
    if (reach.reachable) this.deps.dependency?.answered('root');
    else if (isDown(reach)) this.deps.dependency?.wentDown('root', this.downReason(), reach.unreachableSince ?? this.now().toISOString());
  }

  downReason(): string {
    return this.refusal ?? 'this instance\'s connection to it is closed';
  }

  private again(): void {
    if (this.retry || !this.socket) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      if (this.socket && !this.socket.connected) this.socket.connect();
    }, this.retryMs());
    this.retry.unref();
  }

  private tellOwner(tell: 'down' | 'back'): void {
    const message = rootReachPush(tell, this.deps.rootUrl, this.reach!, this.now());
    this.deps.tell(this.deps.ownerId, { ...message, path: `/#${HOME_PAGE}`, tag: 'koala-root' })
      .catch((err: Error) => this.say(`could not tell the owner: ${err.message}`));
  }

  private say(message: string): void {
    if (this.refusal === message) return;
    this.refusal = message;
    (this.deps.log ?? console.warn)(`[root-presence] ${message}`);
  }

  private retryMs(): number {
    return this.deps.retryMs ?? PRESENCE_RETRY_MS;
  }

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }
}
