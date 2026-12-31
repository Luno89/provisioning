import type express from 'express';
import type { Client } from '@temporalio/client';
import { claimSettingsFrom, type AccessRevocations, type Database, type RoleConfig, holdsAccounts, principalOf, type SecretKey, type UserMetadata } from '../../platform/index.js';
import type { Mounts } from '../../platform/index.js';
import { AccountRemovalService, temporalKoalaRemovals, temporalRemovalWorkflows } from '../services/AccountRemovalService.js';
import { ProjectInviteLimitsService } from '../services/ProjectInviteLimitsService.js';
import type { CliSignIns, SecurityEvents } from '../services/SecurityEvents.js';
import type { SecurityHappenings } from '../services/SecurityHappenings.js';
import type { SecurityMailer } from '../services/SecurityMailer.js';
import { ROOT_REMOVAL_STEPS, ROOT_REMOVAL_WORKFLOW } from '../lib/account-removal.js';
import { accountRouter } from '../routes/account.js';
import type { Devices } from '../routes/device.js';
import { adminRouter } from '../routes/admin.js';
import { QUEUES } from '../../platform/index.js';

export interface AccountsWiringDeps {
  app: Mounts;
  role: RoleConfig;
  db: Database;
  temporal: () => Client | Promise<Client>;
  operatorOnly: express.RequestHandler;
  clearSession: (res: express.Response) => void;
  devices: Pick<Devices, 'confirmed'>;
  revocations?: AccessRevocations | undefined;
  currentRelease?: string | undefined;
  tellInstance: ((instanceId: string, event: string) => void) | undefined;
  sessionKey: SecretKey;
  security: SecurityEvents;
  cliSignIns: CliSignIns | undefined;
  mailer: SecurityMailer;
  happenings: SecurityHappenings;
}

export function wireAccounts(deps: AccountsWiringDeps): AccountRemovalService | undefined {
  const { app, role, db, tellInstance, cliSignIns } = deps;
  if (!holdsAccounts(role)) return undefined;
  if (!tellInstance) throw new Error('root removes accounts with their Koalas, and nothing here tells a Koala its owner is being removed');
  if (!cliSignIns) throw new Error('root lists the sign-ins of the CLI and ends them, and nothing here holds them');
  const principalFor = (user: Pick<UserMetadata, 'id' | 'roles'>) => principalOf(user, claimSettingsFrom(role));
  const removal = new AccountRemovalService({
    store: db,
    workflows: temporalRemovalWorkflows(deps.temporal, QUEUES.host),
    workflowType: ROOT_REMOVAL_WORKFLOW,
    steps: ROOT_REMOVAL_STEPS,
    instances: () => db.instances.getInstances(),
    releases: () => db.instances.getReleases(),
    currentRelease: deps.currentRelease,
    watches: () => db.instances.getWatches(),
    logouts: () => db.instances.pendingLogouts(),
    principalFor,
    revocations: deps.revocations,
    machines: () => db.machines.getLocalAgentDevices(),
    koalas: temporalKoalaRemovals(deps.temporal, tellInstance),
  });
  app.use('/api/account', accountRouter({ removal, clearSession: deps.clearSession, progressKey: deps.sessionKey, confirmed: deps.devices.confirmed, security: deps.security, cliSignIns }));
  app.use('/api/admin', adminRouter({ db, operatorOnly: deps.operatorOnly, mailer: deps.mailer, happenings: deps.happenings, inviteLimits: new ProjectInviteLimitsService({ store: db.accounts, principalFor }), removal }));
  return removal;
}
