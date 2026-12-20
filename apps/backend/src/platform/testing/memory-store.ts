import session from 'express-session';
import { heldBy, heldOf, type BrowserSessionsOf, type HeldSession, type RenewingSession, type SessionRenewal } from '../lib/browser-session.js';
import { attemptsKeptUntil, type LockoutRule, type SignInAttempts } from '../lib/http-limits.js';
import type { MigrationRecord } from '../lib/migrations.js';
import { answeringOnce, type PlatformStore } from '../store.js';
import type { DependencyStateRow } from '../lib/dependencies.js';
import { asStored } from './as-stored.js';
import { copied } from './memory-records.js';

interface Attempts {
  failures: number[];
  expiresAt: number;
}

export class MemoryPlatformStore implements PlatformStore {
  private readonly migrations = new Map<string, Omit<MigrationRecord, 'name'>>();
  private readonly signInAttempts = new Map<string, Attempts>();
  private readonly dependencyStateRows = new Map<string, DependencyStateRow>();

  async saveDependencyState(row: DependencyStateRow): Promise<void> {
    const { since, reason, ...rest } = row;
    this.dependencyStateRows.set(`${row.process}:${row.dependency}`, asStored({ ...rest, ...(since ? { since } : {}), ...(reason ? { reason } : {}) }));
  }

  async dependencyStates(): Promise<DependencyStateRow[]> {
    return copied([...this.dependencyStateRows.values()]);
  }

  async ensureIndexes(): Promise<void> {}

  private readonly sessions = answeringOnce(new session.MemoryStore());

  browserSessions(): session.Store {
    return this.sessions;
  }

  private async allSessions(): Promise<Record<string, session.SessionData>> {
    return new Promise((resolve, reject) => {
      this.sessions.all((err, found) => (err ? reject(err as Error) : resolve((found ?? {}) as Record<string, session.SessionData>)));
    });
  }

  async browserSessionsOf(sub: string): Promise<Array<{ id: string; held: HeldSession }>> {
    return Object.entries(await this.allSessions()).filter(([, held]) => held.person?.sub === sub).map(([id, held]) => ({ id, held: heldOf(held) }));
  }

  private readonly renewing = new Map<string, string>();

  private async sessionAt(sid: string): Promise<session.SessionData | undefined> {
    return new Promise((resolve, reject) => {
      this.sessions.get(sid, (err, found) => (err ? reject(err as Error) : resolve(found ?? undefined)));
    });
  }

  async claimSessionRenewal(sid: string, refresh: string, holder: string): Promise<boolean> {
    const held = await this.sessionAt(sid);
    if (held?.person?.tokens.refresh !== refresh || this.renewing.has(sid)) return false;
    this.renewing.set(sid, holder);
    return true;
  }

  async renewingOf(sid: string): Promise<RenewingSession | undefined> {
    const held = await this.sessionAt(sid);
    if (!held) return undefined;
    const holder = this.renewing.get(sid);
    return { ...(held.person ? { person: held.person } : {}), ...(holder ? { renewing: holder } : {}) };
  }

  async finishSessionRenewal(sid: string, holder: string, renewal: SessionRenewal): Promise<void> {
    if (this.renewing.get(sid) !== holder) return;
    this.renewing.delete(sid);
    const held = await this.sessionAt(sid);
    if (!held) return;
    if (renewal === 'ended') await new Promise<void>((resolve, reject) => { this.sessions.destroy(sid, (err) => (err ? reject(err as Error) : resolve())); });
    else if (!renewal.kept) await new Promise<void>((resolve, reject) => { this.sessions.set(sid, { ...held, person: renewal.person }, (err) => (err ? reject(err as Error) : resolve())); });
  }

  async endBrowserSessions(of: BrowserSessionsOf): Promise<string[]> {
    const all = await this.allSessions();
    const ids = Object.entries(all).filter(([id, held]) => heldBy(id, held, of)).map(([id]) => id);
    for (const id of ids) await new Promise<void>((resolve, reject) => { this.sessions.destroy(id, (err) => (err ? reject(err as Error) : resolve())); });
    return ids;
  }

  async hasMigration(name: string): Promise<boolean> {
    return this.migrations.has(name);
  }

  async dropFenceRecords(): Promise<Record<string, number>> {
    return { fences: 0, fenceAcks: 0, koalaProcesses: 0 };
  }

  async recordMigration(record: MigrationRecord): Promise<void> {
    const { name, ...rest } = record;
    this.migrations.set(name, asStored(rest));
  }

  async attemptsOf(key: string): Promise<SignInAttempts | undefined> {
    const attempts = this.signInAttempts.get(key);
    return attempts ? { failures: [...attempts.failures] } : undefined;
  }

  async countFailure(key: string, now: number, rule: LockoutRule): Promise<{ before: SignInAttempts | undefined; after: SignInAttempts }> {
    const previous = this.signInAttempts.get(key);
    const before = previous ? { failures: [...previous.failures] } : undefined;
    const after = { failures: [...(before?.failures ?? []).filter((at) => at > now - rule.windowMs), now] };
    this.signInAttempts.set(key, { failures: [...after.failures], expiresAt: attemptsKeptUntil({ failures: [now] }, rule) });
    return copied({ before, after });
  }

  async clearAttempts(key: string): Promise<void> {
    this.signInAttempts.delete(key);
  }

}
