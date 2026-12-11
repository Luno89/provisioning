import { describe, expect, expectTypeOf, it } from 'vitest'
import { type RootSignInProvider, type ServerOrder, cancelServerOrder, checkZones, downloadRecoveryKit, getServerOrder, listRootSignInProviders, listServerOrders, quoteServer, revealSetupCode, revealSshKey, sayKeyInstalled, takeOverServer } from './server-orders'
import { getVpsCatalog, refreshVpsCatalog } from './vps-catalog'
import { PASSWORD, startBackend } from '../../../test/backend/site'
import { DATA_KEY } from '../../../test/backend/machines'
import { outsideThisTier } from '../../../test/backend/outside'
import type { Wire } from '../../../test/backend/wire'
import { serverOrdersRouter } from '../../../../../backend/src/infrastructure/routes/server-orders'
import { vpsCatalogRouter } from '../../../../../backend/src/infrastructure/routes/vps-catalog'
import { ServerOrderService, type ServerOrderView } from '../../../../../backend/src/infrastructure/services/ServerOrderService'
import { VpsCatalogService } from '../../../../../backend/src/infrastructure/services/VpsCatalogService'
import { CredentialService } from '../../../../../backend/src/infrastructure/services/CredentialService'
import type { RootSignInProvider as BackendRootSignInProvider } from '../../../../../backend/src/infrastructure/lib/root-sign-in'
import { arrayWith, containing, objectWith } from '../../../../../backend/src/platform/lib/test-matchers'
import { encryptValue } from '../../../../../backend/src/platform/lib/crypto'
import type { Database } from '../../../../../backend/src/platform/lib/db-interface'
import type { UserMetadata } from '../../../../../backend/src/platform/lib/types'
import type { ServerOrder as StoredOrder } from '../../../../../backend/src/infrastructure/lib/server-orders'

let stored: Database | undefined
const backend = await startBackend(({ api, db, auth, devices }) => {
  stored = db
  const credentials = new CredentialService(db, DATA_KEY)
  const operatorOnly = auth.requireOperator('administer')
  api.use('/server-orders', serverOrdersRouter({
    operatorOnly,
    confirmed: (req) => devices.confirmed(req, (req as unknown as { user: UserMetadata }).user),
    serverOrders: new ServerOrderService({
      store: db.infrastructure,
      dataKey: DATA_KEY,
      credentials,
      startFollowing: outsideThisTier('Temporal'),
      stopFollowing: outsideThisTier('Temporal'),
    }),
  }))
  api.use('/vps-catalog', vpsCatalogRouter({ operatorOnly, vpsCatalogService: new VpsCatalogService(outsideThisTier('the VPS providers\' price lists')) }))
})

await backend.signIn()

const ASK = { planCode: 'vps-2025-model1', planLabel: 'VPS-1', datacenter: 'GRA', domain: 'koala-root.dev', ingressDomain: 'koala-people.app', acmeEmail: 'ops@koala-root.dev', domainDns: 'cloudflare', ingressDns: 'porkbun' }

expectTypeOf<Wire<ServerOrderView>>().toExtend<ServerOrder>()
expectTypeOf<Wire<BackendRootSignInProvider>>().toExtend<RootSignInProvider>()

describe('Host Koala on a server, as its page asks for it', () => {
  it('has no orders to begin with', async () => {
    expect(await listServerOrders()).toEqual([])
  })

  it('lists the sign-in providers root can offer, each with its redirect address for the domain typed', async () => {
    const providers = await listRootSignInProviders('koala-root.dev')
    expect(providers).toEqual(arrayWith([objectWith({ id: 'google', label: 'Google', redirectUri: 'https://app.koala-root.dev/api/auth/provider/google/callback' })]))
    expect(providers.every((provider) => provider.fields.length > 0)).toBe(true)
  })

  it('refuses a quote whose domains, email or plan are missing, saying what to fix', async () => {
    await expect(quoteServer({ ...ASK, ingressDomain: ASK.domain })).rejects.toMatchObject({ response: { status: 400 } })
    await expect(quoteServer({ ...ASK, acmeEmail: 'nobody' })).rejects.toMatchObject({ response: { status: 400, data: { error: 'Give an email address for the certificate authority.' } } })
    await expect(quoteServer({ ...ASK, planCode: '' })).rejects.toMatchObject({ response: { status: 400, data: { error: 'Pick a plan and a datacenter.' } } })
  })

  it('refuses a quote until the DNS provider\'s credentials are stored, saying where to add them', async () => {
    await expect(quoteServer(ASK)).rejects.toMatchObject({ response: { status: 409, data: { error: containing('Add your Cloudflare DNS credentials under Cloud providers first.') } } })
  })

  it('answers 404 for an order that does not exist, whatever is asked of it', async () => {
    const missing = { response: { status: 404, data: { error: 'No such server order' } } }
    await expect(getServerOrder('none')).rejects.toMatchObject(missing)
    await expect(cancelServerOrder('none')).rejects.toMatchObject(missing)
    await expect(revealSetupCode('none')).rejects.toMatchObject(missing)
    await expect(revealSshKey('none')).rejects.toMatchObject(missing)
    await expect(sayKeyInstalled('none')).rejects.toMatchObject(missing)
  })

  it('gives root\'s recovery kit only with the password, then says it was downloaded', async () => {
    const me = await backend.signIn()
    const kit = { format: 'koala-recovery-kit', version: 1, domain: 'koala-root.dev', release: 'v2026.12.10', madeAt: '2026-12-11T10:05:00.000Z', settings: { DATA_KEY: 'k' } }
    const order: StoredOrder = {
      id: 'kit-order', ownerId: me.id, provider: 'ovh', purpose: 'root', subsidiary: 'FR', planCode: 'vps', planLabel: 'VPS-1', datacenter: 'GRA', domain: 'koala-root.dev', ingressDomain: 'koala-people.app',
      acmeEmail: 'ops@koala-root.dev', dns: { domain: 'cloudflare', ingress: 'porkbun' }, quote: { currency: 'EUR', withoutTax: 1, tax: 0, withTax: 1, monthly: 1, setupFee: 0, lines: [], contracts: [] },
      quotedAt: '2026-12-11T00:00:00.000Z', state: 'ready', sealedRecoveryKit: encryptValue(JSON.stringify(kit), DATA_KEY), recoveryKitMadeAt: kit.madeAt, createdAt: '2026-12-11T00:00:00.000Z', updatedAt: '2026-12-11T00:00:00.000Z',
    }
    await stored!.infrastructure.saveServerOrder(order)
    expect(await getServerOrder('kit-order')).toMatchObject({ recoveryKit: 'not-downloaded', recoveryKitMadeAt: kit.madeAt })
    await expect(downloadRecoveryKit('kit-order', { password: 'not the password at all' })).rejects.toMatchObject({ response: { status: 403 } })
    expect((await getServerOrder('kit-order')).recoveryKit).toBe('not-downloaded')
    const file = await downloadRecoveryKit('kit-order', { password: PASSWORD })
    expect(file.fileName).toBe('koala-recovery-kit-koala-root.dev-2026-12-11.json')
    expect(JSON.parse(file.text)).toEqual(kit)
    expect((await getServerOrder('kit-order')).recoveryKit).toBe('downloaded')
  })

  it('refuses to take over a server not named by its public IPv4 address, saying what to fix', async () => {
    const ask = { domain: ASK.domain, ingressDomain: ASK.ingressDomain, acmeEmail: ASK.acmeEmail }
    await expect(takeOverServer({ ...ask, address: ' ' })).rejects.toMatchObject({ response: { status: 400, data: { error: 'Name the server\'s public IPv4 address.' } } })
    await expect(takeOverServer({ ...ask, address: 'root.koala-root.dev' })).rejects.toMatchObject({ response: { status: 400, data: { error: containing('root.koala-root.dev is not an IPv4 address') } } })
    await expect(takeOverServer({ ...ask, address: '10.1.2.3' })).rejects.toMatchObject({ response: { status: 400, data: { error: '10.1.2.3 is a private, loopback, mesh or reserved address' } } })
    expect((await listServerOrders()).filter((order) => order.takeOver)).toEqual([])
  })

  it('refuses "I ran it" for an order that is not waiting for the command on the server', async () => {
    const me = await backend.signIn()
    const order: StoredOrder = {
      id: 'running-order', ownerId: me.id, provider: 'ovh', purpose: 'root', domain: 'koala-root.dev', ingressDomain: 'koala-people.app', acmeEmail: 'ops@koala-root.dev',
      dns: { domain: 'cloudflare', ingress: 'porkbun' }, takeOver: { address: '51.68.10.20', hostKey: 'ssh-ed25519 AAAAHOST' }, ip: '51.68.10.20', state: 'ready', workflowId: 'root-node-running-order',
      createdAt: '2026-12-11T00:00:00.000Z', updatedAt: '2026-12-11T00:00:00.000Z',
    }
    await stored!.infrastructure.saveServerOrder(order)
    await expect(sayKeyInstalled('running-order')).rejects.toMatchObject({ response: { status: 409, data: { error: containing('not waiting for the command on the server') } } })
    expect((await getServerOrder('running-order')).state).toBe('ready')
  })

  it('refuses a zone check that names no zone, or too many', async () => {
    await expect(checkZones([])).rejects.toMatchObject({ response: { status: 400, data: { error: 'Name one or two zones as ?zone=' } } })
    await expect(checkZones(['a.dev', 'b.dev', 'c.dev'])).rejects.toMatchObject({ response: { status: 400 } })
  })
})

describe('the VPS catalog, as Compare plans asks for it', () => {
  it('refuses filters it cannot read, saying which', async () => {
    await expect(getVpsCatalog('provider=ovh&sort=cheapest')).rejects.toMatchObject({ response: { status: 400, data: { error: containing('sort must be one of price') } } })
    await expect(getVpsCatalog('arch=risc')).rejects.toMatchObject({ response: { status: 400, data: { error: 'arch must be one of x86, arm, unknown' } } })
  })

  it('lets the operator refresh it', async () => {
    expect(await refreshVpsCatalog()).toEqual({ ok: true })
  })
})

describe('what only the operator may do', () => {
  it('refuses server orders and a catalog refresh to someone who is not the operator', async () => {
    await backend.signInAnother('second@koala.test')
    await expect(listServerOrders()).rejects.toMatchObject({ response: { status: 403 } })
    await expect(quoteServer(ASK)).rejects.toMatchObject({ response: { status: 403 } })
    await expect(refreshVpsCatalog()).rejects.toMatchObject({ response: { status: 403 } })
  })
})
