import { REVOKED_SAID, type AccessRevoked, type Database, type DeploymentMetadata, type UserMetadata } from '../../platform/index.js';
import type { AppApi, SignInKoalaSetsUp } from '../../infrastructure/index.js';
import { admissionsFor, CannotBeDone, commandIsMissing, reachesApp, roleIn, stepsFor, workOf, type AppApiWork, type AppWithAccounts, type PersonWithClaims } from '../lib/app-accounts.js';
import { accountRow, admitted, admitting, failing, freed, holding, leftToDo, owing, settled, stepsOwed, withEmails, type AppAccountFailure, type AppAccountRow } from '../lib/app-account-rows.js';
import type { AppSession } from '../lib/app-session-page.js';
import { makesAccounts, type AccountFound, type AccountReach, type AppAdapter, type AppHttp, type AppPerson, type HeldAccount } from './app-apis.js';

export type AppExec = (dep: DeploymentMetadata, container: string, command: readonly string[]) => Promise<void>;

export type AppApiAt = (dep: DeploymentMetadata, api: AppApi) => Promise<AppHttp>;

export interface AppRunners {
  exec: AppExec;
  at: AppApiAt;
}

export interface AppHeld extends AppWithAccounts {
  dep: DeploymentMetadata;
  spec: SignInKoalaSetsUp;
}

export interface PersonAdmitted extends PersonWithClaims {
  email?: string | undefined;
  claimsAt?: number | undefined;
}

export interface AppAccountsDeps {
  db: Pick<Database, 'infrastructure' | 'accounts' | 'instances'>;
  held: () => Promise<AppHeld[]>;
  adapterOf: (api: AppApi) => AppAdapter;
  keyOf: (dep: DeploymentMetadata, adapter: AppAdapter) => string;
  passwords: { seal: (plain: string) => string; open: (sealed: string) => string };
  told?: ((ownerId: string | undefined) => void) | undefined;
}

const ACCOUNT_REACH: Readonly<Record<AppApiWork, { method: 'endSessions' | 'disable' | 'removeForGood'; failed: string; doing: string; command: string }>> = {
  'end-sessions': { method: 'endSessions', failed: 'sessions could not be ended', doing: 'end sessions', command: 'ends sessions' },
  disable: { method: 'disable', failed: 'account could not be disabled', doing: 'disable an account', command: 'disables an account' },
  'remove-for-good': { method: 'removeForGood', failed: 'account could not be removed', doing: 'remove an account', command: 'removes an account' },
};

const emailsOf = (user: UserMetadata | undefined): string[] => (user ? [...(user.email ? [user.email] : []), ...(user.formerEmails ?? [])] : []);

const failureOf = (err: unknown, saidAs: (why: string) => string): AppAccountFailure => {
  const why = (err as Error).message;
  return { said: saidAs(why), why, ...(err instanceof CannotBeDone ? { stuck: true as const } : {}), at: new Date().toISOString() };
};

export class AppAccounts {
  private readonly turns = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: AppAccountsDeps) {}

  async revoked(event: AccessRevoked, run: AppRunners, kept: () => void = () => undefined): Promise<void> {
    const user = await this.deps.db.accounts.getUserById(event.personId);
    const at = Date.parse(event.at);
    const touched: AppHeld[] = [];
    for (const app of await this.deps.held()) {
      const steps = stepsFor(event, app);
      if (steps.length === 0) continue;
      await this.change(app, event.personId, (row) => owing(withEmails(row, emailsOf(user)), steps, at));
      touched.push(app);
    }
    kept();
    const failed = (await Promise.all(touched.map((app) => this.inTurn(app.id, () => this.carriedFor(app, event.personId, run))))).flat();
    if (failed.length > 0) throw new Error(`${REVOKED_SAID[event.because]}, yet their accounts could not be reached in every app: ${failed.join('; ')}`);
  }

  async admitted(person: PersonAdmitted, at: AppApiAt): Promise<void> {
    const apps = await this.deps.held();
    const claimsAt = person.claimsAt ?? Date.now();
    const admissions = admissionsFor(person, apps, (app) => apps.find((entry) => entry.id === app.id)!.spec.appRoles.admin);
    const kept = new Set((await this.rows()).map((row) => row.id));
    const emails = await this.emailsKnownOf(person);
    const asked: AppHeld[] = [];
    for (const app of apps) {
      const admission = admissions.find((entry) => entry.deploymentId === app.id);
      if (admission) {
        await this.change(app, person.sub, (row) => admitting(withEmails(row, emails), admission.as, claimsAt));
        asked.push(app);
      } else if (reachesApp(person, app) && kept.has(accountRow(app, person.sub).id)) {
        await this.change(app, person.sub, (row) => admitting(row, '', claimsAt, false));
      }
    }
    await Promise.all(asked.map((app) => this.inTurn(app.id, async () => {
      for (const row of await this.rows(app.id, person.sub)) if (stepsOwed(row).length === 0) await this.admit(app, row, at);
      await this.show(app.id);
    })));
  }

  async handOver(deploymentId: string, person: PersonAdmitted, run: AppRunners): Promise<AppSession> {
    return this.inTurn(deploymentId, async () => {
      const app = (await this.deps.held()).find((entry) => entry.id === deploymentId);
      if (app?.spec.method !== 'account') throw new CannotBeDone('Koala signs nobody in to this app itself');
      const as = roleIn(person, app, app.spec.appRoles.admin);
      if (as === undefined) throw new CannotBeDone(`${app.dep.name} is not shared with you`);
      const claimsAt = person.claimsAt ?? Date.now();
      const emails = await this.emailsKnownOf(person);
      const row = await this.change(app, person.sub, (held) => admitting(withEmails(held, emails), '', claimsAt, false));
      if (row.admission?.claimsAt !== claimsAt) throw new CannotBeDone('what you may do there changed since you signed in to Koala; sign in again');
      try {
        return await this.sessionIn(app, await this.settledFirst(app, row, run), as, claimsAt, run.at);
      } finally {
        await this.show(app.id);
      }
    });
  }

  private async settledFirst(app: AppHeld, row: AppAccountRow, run: AppRunners): Promise<AppAccountRow> {
    if (stepsOwed(row).length === 0) return row;
    await this.carry(app, row, run);
    const now = (await this.rows(app.id, row.personId))[0]!;
    if (now.failed) throw new Error(`your earlier sessions there could not be ended: ${now.failed.why}`);
    return now;
  }

  private async sessionIn(app: AppHeld, row: AppAccountRow, as: string, claimsAt: number, at: AppApiAt): Promise<AppSession> {
    const { person } = await this.personOf(app, row);
    try {
      const { role, api, adapter } = this.inApp(app, as);
      if (!makesAccounts(adapter)) throw new CannotBeDone(`${app.dep.name}'s sign-in says Koala makes accounts in it, yet Koala has no way to do that there`);
      const keep = async ({ account, password }: HeldAccount): Promise<void> => {
        await this.change(app, row.personId, (held) => holding(held, { account, password: password && this.deps.passwords.seal(password) }));
      };
      const session = await adapter.handOver(await at(app.dep, api), this.deps.keyOf(app.dep, adapter), person, role, keep);
      await this.change(app, row.personId, (held) => admitted(held, claimsAt));
      return session;
    } catch (err) {
      await this.change(app, row.personId, (held) => failing(held, failureOf(err, (why) => `${person.email ?? row.personId} could not be signed in to ${app.dep.name}: ${why}`)));
      throw err;
    }
  }

  private async emailsKnownOf(person: PersonAdmitted): Promise<string[]> {
    return [...new Set([...(person.email ? [person.email] : []), ...emailsOf(await this.deps.db.accounts.getUserById(person.sub))])];
  }

  async carryOut(deploymentId: string, run: AppRunners): Promise<boolean> {
    return this.inTurn(deploymentId, async () => {
      const app = (await this.deps.held()).find((entry) => entry.id === deploymentId);
      if (!app) return false;
      for (const row of (await this.rows(deploymentId)).filter(leftToDo)) await this.carry(app, row, run);
      await this.show(deploymentId);
      return (await this.rows(deploymentId)).some(leftToDo);
    });
  }

  async appsLeft(): Promise<string[]> {
    const held = new Set((await this.deps.held()).map((app) => app.id));
    return [...new Set((await this.rows()).filter(leftToDo).map((row) => row.deploymentId))].filter((id) => held.has(id));
  }

  async freeStuck(deploymentId?: string): Promise<void> {
    for (const row of (await this.rows(deploymentId)).filter((entry) => entry.failed)) {
      await this.change({ id: row.deploymentId }, row.personId, freed);
    }
  }

  async setUpAgain(deploymentId: string): Promise<void> {
    await this.freeStuck(deploymentId);
    await this.show(deploymentId);
  }

  async forget(deploymentId: string): Promise<void> {
    await this.deps.db.instances.deleteAppAccounts(deploymentId);
  }

  private async rows(deploymentId?: string, personId?: string): Promise<AppAccountRow[]> {
    return (await this.deps.db.instances.getAppAccounts())
      .filter((row) => (deploymentId === undefined || row.deploymentId === deploymentId) && (personId === undefined || row.personId === personId));
  }

  private async change(app: { id: string; ownerId?: string | undefined }, personId: string, next: (row: AppAccountRow) => AppAccountRow): Promise<AppAccountRow> {
    const row = (await this.rows(app.id, personId))[0] ?? accountRow(app, personId);
    const changed = next(row);
    if (changed === row || await this.deps.db.instances.saveAppAccount(changed)) return changed;
    return this.change(app, personId, next);
  }

  private inTurn<T>(deploymentId: string, act: () => Promise<T>): Promise<T> {
    const turn = (this.turns.get(deploymentId) ?? Promise.resolve()).then(act, act);
    this.turns.set(deploymentId, turn);
    return turn;
  }

  private async carriedFor(app: AppHeld, personId: string, run: AppRunners): Promise<string[]> {
    for (const row of (await this.rows(app.id, personId)).filter(leftToDo)) await this.carry(app, row, run);
    await this.show(app.id);
    return (await this.rows(app.id, personId)).flatMap((row) => (row.failed ? [`${app.dep.name}: ${row.failed.why}`] : []));
  }

  private async carry(app: AppHeld, row: AppAccountRow, run: AppRunners): Promise<void> {
    const failures: AppAccountFailure[] = [];
    let now = row;
    for (const { step, at, overtaken } of stepsOwed(row)) {
      const done = overtaken ? { account: undefined } : await this.stepped(app, row, step, run);
      if ('failed' in done) failures.push(done.failed);
      else now = await this.change(app, row.personId, (held) => settled(held, step, at, done.account));
    }
    const [first] = failures;
    if (first) {
      const stuck = failures.every((failure) => failure.stuck);
      await this.change(app, row.personId, (held) => failing(held, { said: first.said, why: first.why, ...(stuck ? { stuck: true as const } : {}), at: first.at }));
    } else {
      await this.admit(app, now, run.at);
    }
  }

  private async stepped(app: AppHeld, row: AppAccountRow, step: AppApiWork, run: AppRunners): Promise<{ account: AccountFound } | { failed: AppAccountFailure }> {
    const work = workOf(app, step, row.personId);
    const { person, known } = await this.personOf(app, row);
    try {
      if ('command' in work) {
        await run.exec(app.dep, work.container, work.command).catch((err: unknown) => {
          const why = (err as Error).message;
          throw commandIsMissing(why) ? new CannotBeDone(`this version of ${app.dep.name} has no command Koala ${ACCOUNT_REACH[step].command} with: ${why}`) : err;
        });
        return { account: undefined };
      }
      if (!app.spec.api) throw new CannotBeDone(`${app.dep.name}'s sign-in reaches accounts through its API, yet names none`);
      const adapter = this.deps.adapterOf(app.spec.api);
      if (makesAccounts(adapter) && !row.account && !row.password) return { account: undefined };
      const reach = this.reachOf(app, adapter, step);
      const apiKey = this.deps.keyOf(app.dep, adapter);
      return { account: (await reach(await run.at(app.dep, app.spec.api), apiKey, person, known)) ?? undefined };
    } catch (err) {
      const what = 'command' in work ? 'account could not be reached' : ACCOUNT_REACH[step].failed;
      return { failed: failureOf(err, (why) => `${person.email ?? row.personId}'s ${what} in ${app.dep.name}: ${why}`) };
    }
  }

  private async admit(app: AppHeld, row: AppAccountRow, at: AppApiAt): Promise<void> {
    const { admission } = row;
    if (!row.admitting || !admission) return;
    const done = await this.letIn(app, row, admission.as, at);
    await this.change(app, row.personId, (held) => ('failed' in done ? failing(held, done.failed) : admitted(held, admission.claimsAt, done.account)));
  }

  private async letIn(app: AppHeld, row: AppAccountRow, as: string, at: AppApiAt): Promise<{ account: AccountFound } | { failed: AppAccountFailure }> {
    const { person, known } = await this.personOf(app, row);
    try {
      const { role, api, adapter } = this.inApp(app, as);
      if (makesAccounts(adapter) || !adapter.admit) throw new CannotBeDone(`${app.dep.name}'s sign-in says Koala lets people back in through its API, yet Koala has no way to do that there`);
      const apiKey = this.deps.keyOf(app.dep, adapter);
      return { account: (await adapter.admit(await at(app.dep, api), apiKey, person, known, role)) ?? undefined };
    } catch (err) {
      return { failed: failureOf(err, (why) => `${person.email ?? row.personId} could not be let back into ${app.dep.name}: ${why}`) };
    }
  }

  private inApp(app: AppHeld, as: string): { role: string | readonly string[]; api: AppApi; adapter: AppAdapter } {
    const role = app.spec.appRoles.values[as];
    const { api } = app.spec;
    if (role === undefined || !api) throw new CannotBeDone(`the role "${as}" is not one of ${app.dep.name}'s roles`);
    return { role, api, adapter: this.deps.adapterOf(api) };
  }

  private reachOf(app: AppHeld, adapter: AppAdapter, step: AppApiWork): AccountReach {
    const reach = adapter[ACCOUNT_REACH[step].method];
    if (!reach) throw new CannotBeDone(`${app.dep.name}'s sign-in says Koala can ${ACCOUNT_REACH[step].doing} through its API, yet Koala has no way to do that there`);
    return reach;
  }

  private async personOf(app: AppHeld, row: AppAccountRow): Promise<{ person: AppPerson; known: string[] }> {
    const users = await this.deps.db.accounts.getUsers();
    const rows = await this.rows();
    const user = users.find((entry) => entry.id === row.personId);
    const [email, ...formerEmails] = [...new Set([...emailsOf(user), ...row.emails])];
    const others = rows.filter((entry) => entry.deploymentId === app.id && entry.personId !== row.personId);
    const othersAccounts = others.flatMap((entry) => (entry.account ? [entry.account] : []));
    const found = new Set(others.filter((entry) => entry.account).map((entry) => entry.personId));
    const unfound = [...users.map((entry) => ({ personId: entry.id, emails: emailsOf(entry) })), ...rows].filter((entry) => entry.personId !== row.personId && !found.has(entry.personId));
    const sharedEmails = [email, ...formerEmails].filter((mine) => mine !== undefined && unfound.some((other) => other.emails.includes(mine))) as string[];
    return {
      person: {
        sub: row.personId,
        ...(email ? { email } : {}),
        ...(formerEmails.length ? { formerEmails } : {}),
        ...(user?.everyEmailKept ? { everyEmailKept: true as const } : {}),
        ...(row.account ? { account: row.account } : {}),
        ...(row.password ? { password: this.deps.passwords.open(row.password) } : {}),
        ...(sharedEmails.length ? { sharedEmails } : {}),
        ...(othersAccounts.length ? { othersAccounts } : {}),
      },
      known: [...new Set([...users.flatMap((entry) => (entry.email ? [entry.email] : [])),...users.flatMap((entry) => entry.formerEmails ?? []), ...rows.flatMap((entry) => entry.emails)])],
    };
  }

  private async show(deploymentId: string): Promise<void> {
    const dep = (await this.deps.db.infrastructure.getDeployments()).find((entry) => entry.id === deploymentId);
    if (!dep) return;
    const said = [...new Set((await this.rows(deploymentId)).flatMap((row) => (row.failed ? [row.failed.said] : [])))].join('; ');
    const before = dep.accountsUndone ?? '';
    const spokenHere = before !== '' && dep.signInStatus === 'failed' && dep.signInReason === before;
    const setUpSpeaks = !spokenHere && dep.signInStatus !== undefined && dep.signInStatus !== 'applied';
    const inStatus = said !== '' && !setUpSpeaks;
    if (said === before && (inStatus === spokenHere)) return;
    await this.deps.db.infrastructure.saveDeploymentInfo({
      id: deploymentId,
      accountsUndone: said,
      ...(inStatus ? { signInStatus: 'failed' as const, signInReason: said } : {}),
      ...(said === '' && spokenHere ? { signInStatus: 'applied' as const, signInReason: '' } : {}),
    });
    this.deps.told?.(dep.ownerId);
  }
}
