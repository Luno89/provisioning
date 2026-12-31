import { reopening, type Reopening } from '@koala/engine-core/reopening';
import type { Followed } from '../../platform/index.js';
import type { ClusterAccess } from '../../infrastructure/index.js';
import { workspaceOwnerOf } from '../../engine-host/sandboxes/workspace-repos.js';
import { proxyLineOf, RefusalCount, sandboxAt, type ProxyLine, type Sandbox } from '../lib/egress-refusals.js';
import type { PoisoningService } from './PoisoningService.js';

export interface EgressRefusalsDeps {
  kube: Pick<ClusterAccess, 'own' | 'follow' | 'kubectl'>;
  poisoning: Pick<PoisoningService, 'refused'>;
  again?: (() => Reopening) | undefined;
  log?: ((message: string) => void) | undefined;
}

export const followingRefusals = (deps: EgressRefusalsDeps) => (): EgressRefusals => {
  const refusals = new EgressRefusals(deps);
  void refusals.follow();
  return refusals;
};

const FOLLOW = ['logs', '-n', 'koala-egress', 'deployment/egress-proxy', '-c', 'squid', '--timestamps', '-f'] as const;

type PodsAt = { listed: string } | { unread: string };

export class EgressRefusals {
  private readonly count = new RefusalCount();
  private readonly asked = new Set<string>();
  private waiting: ProxyLine[] = [];
  private working: Promise<void> = Promise.resolve();
  private last = '';
  private following: Followed | undefined;
  private stopped = false;

  constructor(private readonly deps: EgressRefusalsDeps) {}

  private say(message: string): void {
    (this.deps.log ?? console.warn)(`[egress] ${message}`);
  }

  async follow(): Promise<void> {
    const again = this.deps.again?.() ?? reopening();
    while (!this.stopped) {
      const why = await this.once(() => again.reset()).catch((err: Error) => err.message);
      if (this.stopped) return;
      this.say(`the egress proxy's log stopped being followed, and is followed again: ${why}`);
      await again.after();
    }
  }

  stop(): void {
    this.stopped = true;
    this.following?.stop();
  }

  settled(): Promise<void> {
    return this.working;
  }

  private async once(heard: () => void): Promise<string> {
    let partial = '';
    const since = this.last ? [`--since-time=${this.last.slice(0, 19)}Z`] : [];
    this.following = await this.deps.kube.follow(this.deps.kube.own(), [...FOLLOW, ...since], (chunk) => {
      heard();
      const lines = (partial + chunk).split('\n');
      partial = lines.pop() ?? '';
      this.take(lines);
    });
    if (this.stopped) this.following.stop();
    const ended = await this.following.ended;
    return ended.stderr.trim() || `it ended (${ended.code ?? ended.signal})`;
  }

  private take(lines: readonly string[]): void {
    const already = this.last;
    const fresh = lines.map(proxyLineOf).filter((line): line is ProxyLine => line !== undefined && line.stamp > already);
    if (!fresh.length) return;
    this.last = fresh.at(-1)!.stamp;
    this.waiting.push(...fresh);
    this.working = this.working.then(() => this.work());
  }

  private async work(): Promise<void> {
    const lines = this.waiting;
    this.waiting = [];
    const listed = new Map<string, Promise<PodsAt>>();
    for (const line of lines) {
      const asking = `${line.from} ${line.to}`;
      if (line.verdict === 'allowed' && !this.asked.delete(asking)) continue;
      if (line.verdict === 'asked who') this.asked.add(asking);
      const pods = listed.get(line.from) ?? this.podsAt(line);
      listed.set(line.from, pods);
      const sandbox = this.sandboxOf(line, await pods);
      if (!sandbox) continue;
      const found = this.count.heard(sandbox, line, workspaceOwnerOf(sandbox.runId) !== undefined);
      if (found) await this.deps.poisoning.refused(found).catch((err: Error) => this.say(`run ${sandbox.runId} was refused ${found.times} times, and that could not be recorded: ${err.message}`));
    }
  }

  private podsAt(line: ProxyLine): Promise<PodsAt> {
    return this.deps.kube.kubectl(this.deps.kube.own(), ['get', 'pods', '-A', '-l', 'app=koala-workspace', '--field-selector', `status.podIP=${line.from}`, '-o', 'json'])
      .then((listed) => ({ listed }), (err: Error) => ({ unread: err.message }));
  }

  private sandboxOf(line: ProxyLine, pods: PodsAt): Sandbox | undefined {
    if ('unread' in pods) {
      if (line.verdict === 'refused') this.say(`${line.from} was refused ${line.to}, and whose sandbox it is could not be read: ${pods.unread}`);
      return undefined;
    }
    const sandbox = sandboxAt(pods.listed, line.stamp);
    if (!sandbox && line.verdict === 'refused') this.say(`${line.from} was refused ${line.to}, and no sandbox has that address`);
    return sandbox;
  }
}
