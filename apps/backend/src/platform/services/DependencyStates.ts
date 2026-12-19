import type { ObservableResult } from '@opentelemetry/api';
import { koalaMetrics } from '@koala/engine-core/telemetry';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import { until, type Judged, type Listener, type Source } from '@koala/engine-core/until';
import { retryAfterMsOf } from '@koala/engine-core/failures';
import { DEPENDENCIES, DependencyDownError, failureOf, type DependencyDown, type DependencyId, type DependencyRefusals, type DependencyReporter, type DependencyState, type DependencyStateRow } from '../lib/dependencies.js';
import { readinessOf, type OffNeeds, type Readiness } from '../lib/readiness.js';
import type { KoalaProcess } from '../lib/settings.js';

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const judgeAnswering = (state: DependencyState): Judged<void> =>
  state.state === 'answering' ? { done: undefined } : state.state === 'refused' ? { hopeless: `refused, and will not be asked again: ${state.reason}` } : { waiting: state.reason };

export type DependencyCheck = () => Promise<void>;

export type DependencyChange = (dependency: DependencyId, state: DependencyState) => void;

export interface DependencyStatesDeps {
  process: KoalaProcess;
  described: readonly DependencyId[];
  record?: ((row: DependencyStateRow) => Promise<void>) | undefined;
  where?: Partial<Record<DependencyId, string>> | undefined;
  firstMs?: number | undefined;
  now?: (() => Date) | undefined;
  log?: ((line: string) => void) | undefined;
}

const ANSWERING: DependencyState = { state: 'answering' };

export class DependencyStates implements DependencyReporter, DependencyRefusals {
  private readonly described: ReadonlySet<DependencyId>;
  private readonly states = new Map<DependencyId, DependencyState>();
  private readonly checks = new Map<DependencyId, DependencyCheck>();
  private readonly told = new Set<DependencyId>();
  private readonly timers = new Map<DependencyId, ReturnType<typeof setTimeout>>();
  private readonly backoff = new Map<DependencyId, Reopening>();
  private readonly unwritten = new Map<DependencyId, DependencyStateRow>();
  private readonly written = new Set<DependencyId>();
  private readonly strays = new Set<string>();
  private readonly seen = new Set<DependencyId>();
  private readonly listeners = new Map<DependencyId, (() => Promise<void> | void)[]>();
  private readonly changes = new Map<DependencyId, Set<Listener<DependencyState>>>();
  private readonly heard = new Set<DependencyChange>();
  private stopped = false;
  private readonly observe = (observed: ObservableResult): void => {
    for (const dependency of this.described) observed.observe(this.stateOf(dependency).state === 'answering' ? 1 : 0, { dependency });
  };

  constructor(private readonly deps: DependencyStatesDeps) {
    this.described = new Set(deps.described);
    koalaMetrics().dependencyUp.addCallback(this.observe);
  }

  uses(dependency: DependencyId): boolean {
    return this.described.has(dependency);
  }

  checkWith(dependency: DependencyId, check: DependencyCheck): void {
    if (!this.described.has(dependency)) return;
    this.checks.set(dependency, check);
    if (this.stateOf(dependency).state === 'down') this.schedule(dependency);
  }

  whenAnswering(dependency: DependencyId, heard: () => Promise<void> | void): void {
    if (!this.described.has(dependency)) return;
    this.listeners.set(dependency, [...(this.listeners.get(dependency) ?? []), heard]);
  }

  answering(dependency: DependencyId, signal?: AbortSignal): Promise<void> {
    if (!this.described.has(dependency)) return Promise.resolve();
    return until(`${DEPENDENCIES[dependency].name} to answer again`, this.changesOf(dependency, signal), judgeAnswering);
  }

  private changesOf(dependency: DependencyId, signal: AbortSignal | undefined): Source<DependencyState> {
    return (listener) => {
      const aborted = (): void => { listener.broke(messageOf(signal?.reason)); };
      const close = (): void => {
        this.changes.get(dependency)?.delete(listener);
        signal?.removeEventListener('abort', aborted);
      };
      if (signal?.aborted) {
        aborted();
        return { close };
      }
      if (this.stopped) {
        listener.broke(this.stoppedWhy());
        return { close };
      }
      const heard = this.changes.get(dependency) ?? new Set();
      this.changes.set(dependency, heard);
      heard.add(listener);
      signal?.addEventListener('abort', aborted, { once: true });
      listener.change(this.stateOf(dependency));
      return { close };
    };
  }

  onChange(heard: DependencyChange): () => void {
    this.heard.add(heard);
    return () => { this.heard.delete(heard); };
  }

  private announce(dependency: DependencyId): void {
    const state = this.stateOf(dependency);
    for (const heard of [...this.heard]) heard(dependency, state);
  }

  private changed(dependency: DependencyId): void {
    const state = this.stateOf(dependency);
    for (const listener of [...(this.changes.get(dependency) ?? [])]) listener.change(state);
  }

  private stoppedWhy(): string {
    return `${this.deps.process} stopped, so it no longer hears whether its dependencies answer`;
  }

  toldByConnection(dependency: DependencyId): void {
    if (!this.described.has(dependency)) return;
    this.told.add(dependency);
  }

  start(): Promise<void> {
    const unchecked = [...this.described].filter((dependency) => !this.checks.has(dependency) && !this.told.has(dependency));
    if (unchecked.length) throw new Error(`${this.deps.process} uses ${unchecked.join(', ')} and was given no way to check ${unchecked.length === 1 ? 'it' : 'them'}`);
    for (const dependency of this.told) if (!this.written.has(dependency)) this.write(dependency);
    return Promise.all([...this.described].filter((dependency) => this.checks.has(dependency)).map((dependency) => this.firstCheck(dependency))).then(() => undefined);
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const heard of this.changes.values()) for (const listener of [...heard]) listener.broke(this.stoppedWhy());
    koalaMetrics().dependencyUp.removeCallback(this.observe);
  }

  failed(dependency: DependencyId, error: unknown): unknown {
    if (!this.known(dependency)) return error;
    const failure = failureOf(error);
    if (failure.kind === 'final') return error;
    const now = this.now();
    this.wentDown(dependency, failure.reason, now.toISOString(), retryAfterMsOf(error, now.getTime()));
    const state = this.stateOf(dependency);
    return state.state === 'down' ? new DependencyDownError(dependency, state.since, state.reason, { cause: error }) : error;
  }

  wentDown(dependency: DependencyId, reason: string, since: string, askedMs?: number): void {
    if (!this.known(dependency)) return;
    this.seen.add(dependency);
    if (this.stateOf(dependency).state !== 'answering') return;
    this.states.set(dependency, { state: 'down', since, reason });
    this.say(`${DEPENDENCIES[dependency].name} isn't answering: ${reason}`);
    this.write(dependency);
    if (askedMs !== undefined) this.backoffOf(dependency).atLeast(askedMs);
    this.schedule(dependency);
    this.announce(dependency);
  }

  refused(dependency: DependencyId, reason: string): void {
    this.seen.add(dependency);
    if (this.stateOf(dependency).state === 'refused') return;
    const timer = this.timers.get(dependency);
    if (timer) clearTimeout(timer);
    this.timers.delete(dependency);
    this.states.set(dependency, { state: 'refused', since: this.now().toISOString(), reason });
    this.say(`${DEPENDENCIES[dependency].name} refused, will not retry: ${reason}`);
    this.write(dependency);
    this.changed(dependency);
    this.announce(dependency);
  }

  answered(dependency: DependencyId): void {
    if (!this.known(dependency)) return;
    if (dependency === 'mongo') this.flush();
    this.seen.add(dependency);
    if (this.stateOf(dependency).state !== 'down') return;
    this.states.set(dependency, ANSWERING);
    const timer = this.timers.get(dependency);
    if (timer) clearTimeout(timer);
    this.timers.delete(dependency);
    this.backoff.get(dependency)?.reset();
    this.say(`${DEPENDENCIES[dependency].name} answers again`);
    this.write(dependency);
    this.tell(dependency);
    this.announce(dependency);
  }

  private tell(dependency: DependencyId): void {
    this.changed(dependency);
    for (const heard of this.listeners.get(dependency) ?? []) void heard();
  }

  measured(dependency: DependencyId): boolean {
    return this.seen.has(dependency);
  }

  readiness(off: OffNeeds = {}): Readiness {
    return readinessOf(this, off);
  }

  stateOf(dependency: DependencyId): DependencyState {
    return this.states.get(dependency) ?? ANSWERING;
  }

  down(): DependencyDown[] {
    return [...new Set([...this.described, ...this.states.keys()])].flatMap((dependency) => {
      const state = this.stateOf(dependency);
      if (state.state === 'answering') return [];
      const where = this.deps.where?.[dependency];
      return [{ dependency, name: DEPENDENCIES[dependency].name, since: state.since, reason: state.reason, process: this.deps.process, ...(where ? { where } : {}), ...(state.state === 'refused' ? { refused: true as const } : {}) }];
    });
  }

  private known(dependency: DependencyId): boolean {
    if (this.described.has(dependency)) return true;
    if (!this.strays.has(dependency)) {
      this.strays.add(dependency);
      this.say(`was told about ${DEPENDENCIES[dependency].name}, which it is not described as using; check its wiring`);
    }
    return false;
  }

  private async firstCheck(dependency: DependencyId): Promise<void> {
    try {
      await this.checks.get(dependency)!();
      const recovers = this.stateOf(dependency).state === 'down';
      this.answered(dependency);
      if (!recovers) this.tell(dependency);
    } catch (err) {
      const failure = failureOf(err);
      if (failure.kind === 'temporary') this.failed(dependency, err);
      else this.wentDown(dependency, `its check at start was refused: ${failure.reason}`, this.now().toISOString());
    }
    if (!this.written.has(dependency)) this.write(dependency);
  }

  private schedule(dependency: DependencyId): void {
    if (this.stopped || this.timers.has(dependency) || !this.checks.has(dependency)) return;
    const timer = this.backoffOf(dependency).later(() => {
      this.timers.delete(dependency);
      void this.recheck(dependency);
    });
    timer.unref?.();
    this.timers.set(dependency, timer);
  }

  private backoffOf(dependency: DependencyId): Reopening {
    const known = this.backoff.get(dependency);
    if (known) return known;
    const made = reopening(this.deps.firstMs);
    this.backoff.set(dependency, made);
    return made;
  }

  private async recheck(dependency: DependencyId): Promise<void> {
    if (this.stopped || this.stateOf(dependency).state !== 'down') return;
    try {
      await this.checks.get(dependency)!();
      this.answered(dependency);
    } catch {
      this.schedule(dependency);
    }
  }

  private write(dependency: DependencyId): void {
    const { record } = this.deps;
    if (!record || dependency === 'mongo') return;
    const state = this.stateOf(dependency);
    const row: DependencyStateRow = {
      process: this.deps.process,
      dependency,
      state: state.state,
      ...(state.state === 'answering' ? {} : { since: state.since, reason: state.reason }),
      at: this.now().toISOString(),
    };
    this.written.add(dependency);
    this.unwritten.delete(dependency);
    record(row).catch((err: unknown) => {
      if (!this.unwritten.size) this.say(`could not record what it sees of its dependencies (${(err as Error).message}); recording it when the database answers`);
      this.unwritten.set(dependency, row);
    });
  }

  private flush(): void {
    const rows = [...this.unwritten.values()];
    if (!rows.length || !this.deps.record) return;
    this.unwritten.clear();
    for (const row of rows) {
      this.deps.record(row).catch(() => {
        if (!this.unwritten.has(row.dependency)) this.unwritten.set(row.dependency, row);
      });
    }
  }

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }

  private say(line: string): void {
    (this.deps.log ?? ((message: string) => console.warn(message)))(`[dependencies] ${this.deps.process}: ${line}`);
  }
}
