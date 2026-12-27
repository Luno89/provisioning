import { reopening, type AccessRevoked, type Reopening, type Watching } from '../../platform/index.js';
import type { AppRunners, PersonAdmitted } from './AppAccounts.js';
import type { AppSignIn } from './AppSignIn.js';

export interface AppAccountKeeperDeps {
  signIn: Pick<AppSignIn, 'revoked' | 'admitted' | 'carryOut' | 'appsLeft' | 'freeStuck'>;
  reach: AppRunners;
  watch: (on: (deploymentId: string) => void) => Watching;
  wait?: (() => Reopening) | undefined;
  problem: (what: string) => void;
}

export class AppAccountKeeper {
  private readonly keeping = new Map<string, { askedAgain: boolean }>();
  private readonly waits = new Set<ReturnType<typeof setTimeout>>();
  private watching: Watching | undefined;
  private stopped = false;

  constructor(private readonly deps: AppAccountKeeperDeps) {}

  async start(): Promise<void> {
    this.watching = this.deps.watch((deploymentId) => this.keep(deploymentId));
    await this.watching.ready;
    await this.deps.signIn.freeStuck();
    await this.look();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const wait of this.waits) clearTimeout(wait);
    await this.watching?.close();
  }

  readonly revoked = (event: AccessRevoked): Promise<void> => new Promise((kept, refused) => {
    this.deps.signIn.revoked(event, this.deps.reach, kept).then(kept, (err: unknown) => {
      refused(err as Error);
      return this.untilDone('which apps have accounts left to bring up to date', () => this.look());
    });
  });

  readonly admitted = (person: PersonAdmitted): Promise<void> => {
    const asSignedIn = { ...person, claimsAt: person.claimsAt ?? Date.now() };
    return this.untilDone(`that ${person.sub} may use the apps shared with them`, async () => {
      await this.deps.signIn.admitted(asSignedIn, this.deps.reach.at);
      await this.look();
    });
  };

  private async look(): Promise<void> {
    for (const deploymentId of await this.deps.signIn.appsLeft()) this.keep(deploymentId);
  }

  private async untilDone(what: string, act: () => Promise<void>, wait: Reopening = this.waiting()): Promise<void> {
    try {
      await act();
    } catch (err) {
      this.deps.problem(`could not read or keep ${what}, and tries again: ${(err as Error).message}`);
      this.later(wait, () => this.untilDone(what, act, wait));
    }
  }

  private keep(deploymentId: string): void {
    const held = this.keeping.get(deploymentId);
    if (held) {
      held.askedAgain = true;
      return;
    }
    this.keeping.set(deploymentId, { askedAgain: false });
    this.carryOutAfter(deploymentId, this.waiting());
  }

  private carryOutAfter(deploymentId: string, wait: Reopening): void {
    this.later(wait, () => this.untilDone(`the accounts in the app ${deploymentId}`, async () => {
      const keeping = { askedAgain: false };
      this.keeping.set(deploymentId, keeping);
      if (await this.deps.signIn.carryOut(deploymentId, this.deps.reach) || keeping.askedAgain) this.carryOutAfter(deploymentId, wait);
      else this.keeping.delete(deploymentId);
    }, wait));
  }

  private later(wait: Reopening, run: () => Promise<void>): void {
    if (this.stopped) return;
    const next = wait.later(() => {
      this.waits.delete(next);
      void run();
    });
    this.waits.add(next);
    next.unref?.();
  }

  private waiting(): Reopening {
    return this.deps.wait?.() ?? reopening();
  }
}
