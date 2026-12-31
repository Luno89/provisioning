import { testAppSigningKey, testIdentityKey } from '../../../../backend/src/platform/testing/keys'
import type { Client, WorkflowHandle, WorkflowStartOptions } from '@temporalio/client'
import type { Site } from './site'
import { SESSION_KEY } from './site'
import { outsideThisTier, type StartedWorkflow } from './outside'
import { wireAccounts } from '../../../../backend/src/accounts/wiring/accounts'
import { SecurityMailer } from '../../../../backend/src/accounts/services/SecurityMailer'
import { roleFromEnv } from '../../../../backend/src/platform/lib/platform-role'

export interface FollowedTemporal {
  client: Client
  started: StartedWorkflow[]
}

export function followedTemporal(): FollowedTemporal {
  const started: StartedWorkflow[] = []
  const handle = (workflowId: string) => ({
    workflowId,
    describe: async () => {
      if (!started.some((entry) => entry.options.workflowId === workflowId)) throw new Error(`workflow ${workflowId} not found`)
      return { status: { name: 'RUNNING' } }
    },
    query: async () => [],
    result: () => new Promise<never>(() => undefined),
  }) as unknown as WorkflowHandle
  const workflow = {
    start: async (type: string | ((...args: never[]) => unknown), options: WorkflowStartOptions) => {
      started.push({ workflowType: typeof type === 'string' ? type : type.name, options })
      return handle(options.workflowId)
    },
    getHandle: (workflowId: string) => handle(workflowId),
  }
  return { client: outsideThisTier<Client>('Temporal', { workflow: outsideThisTier<Client['workflow']>('Temporal workflow', workflow as unknown as Partial<Client['workflow']>) }), started }
}

export const ROOT_ROLE = roleFromEnv({ ROLE: 'root', ROOT_IDENTITY_KEY: testIdentityKey(), ROOT_APP_SIGNING_KEY: testAppSigningKey() })

export function mountAccounts(site: Site, temporal: FollowedTemporal): void {
  wireAccounts({
    app: { use: (path, router) => site.api.use(path.replace(/^\/api/, ''), router) },
    role: ROOT_ROLE,
    cliSignIns: site.rootProvider,
    db: site.db,
    temporal: () => temporal.client,
    operatorOnly: site.auth.requireOperator('manage-accounts'),
    clearSession: site.auth.clearSession,
    devices: site.devices,
    security: site.security,
    happenings: site.happenings,
    mailer: new SecurityMailer({ store: site.db.accounts, mail: outsideThisTier('the mail server'), rootUrl: site.origin, log: () => undefined }),
    tellInstance: () => undefined,
    sessionKey: SESSION_KEY,
  })
}
