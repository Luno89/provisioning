import { ignore } from '@koala/engine-core/failures';
import { apiPath } from '@koala/engine-core/url-path';
import { randomBytes, randomUUID } from 'node:crypto';
import { addressProblem, decryptValue, encryptValue, IRREPLACEABLE_ROOT_SETTINGS, mailCheckFrom, mailHostOf, mailReport, type DependencyReporter, type SecretKey } from '../../platform/index.js';
import type { InfrastructureStore } from '../store.js';
import {
  backupInstallScript, bootstrapScript, configurationFor, envValuesOf, firstSnapshotOf, FOLLOWING, irreplaceableReadCommand, RECOVERY_KIT_FORMAT, RECOVERY_KIT_VERSION, recoveryKitFileName, mandatoryOptions, matchingRootOs, newestRelease, orderStateOf, priceChangeProblem, quoteFromCheckout,
  READY_MARK, redacted, ROOT_OS, rootDomainProblem, setupCodeFrom, STATE_SAID, withoutOrderSecrets, type RecoveryKit, type ServerBackups, type ServerOrder,
  type ServerOrderState, type ServerQuote, keyInstallCommand, takeOverCheckOf, takeOverCheckScript, takeOverStoppedSaid, type ServerTakeOver,
} from '../lib/server-orders.js';
import { backupEnvOf, BackupTargetRefusal, resticRepositoryOf, type MadeBackup } from '../lib/backup-targets.js';
import type { BackupTargets } from './backup/BackupTargets.js';
import { missingFromEnvFile, rootSignInEnv, rootSignInProviders, signInSecretsOf, type RootSignInProvider } from '../lib/root-sign-in.js';
import { credentialEnvOf, dnsProviderNamed, DnsProviderRefusal, type DnsCredentials } from '../lib/dns-providers.js';
import { DnsProviders } from './dns/DnsProviders.js';
import { OvhClient, OvhError, type FetchLike } from './OvhClient.js';
import type { CredentialService } from './CredentialService.js';
import { forwardNotSeen, ipBlockFor, ptrValue, reverseDnsPath, reverseDnsSaid, samePtr, type ReverseDnsState } from '../lib/reverse-dns.js';

export class ServerOrderProblem extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface ServerOrderDeps {
  store: Pick<InfrastructureStore, 'getServerOrders' | 'getServerOrder' | 'saveServerOrder' | 'patchServerOrder' | 'appendServerOrderLog'>;
  dataKey: SecretKey;
  credentials: Pick<CredentialService, 'ovhAccountOf' | 'dnsCredentialsOf'>;
  dns?: DnsProviders;
  startFollowing?: (order: ServerOrder) => Promise<string>;
  stopFollowing?: (workflowId: string) => Promise<void>;
  lsRemote?: () => Promise<string>;
  backupTargets?: Pick<BackupTargets, 'named'>;
  signalOrder?: (workflowId: string, signal: OrderSignal) => Promise<void>;
  makeKeypair?: (comment: string) => Promise<{ publicKey: string; privateKey: string }>;
  reporter?: DependencyReporter | undefined;
  fetchImpl?: FetchLike;
  now?: () => Date;
}

export type OrderSignal = 'backupsAgain' | 'keyInstalled';

export interface BootstrapSsh {
  installer: string;
  run: (target: { host: string; privateKey: string }, script: string, onLine: (line: string) => void) => Promise<number>;
  read: (target: { host: string; privateKey: string }, command: string) => Promise<string>;
}

const SETUP_CODE_SHAPE = /\b[0-9a-f]{32}\b/g;
const LOG_BATCH = 20;

export interface QuoteAsk {
  planCode: string;
  planLabel: string;
  datacenter: string;
  domain: string;
  ingressDomain: string;
  acmeEmail: string;
  domainDns?: string | undefined;
  ingressDns?: string | undefined;
  signIn?: unknown;
}

export interface TakeOverAsk {
  address: string;
  domain: string;
  ingressDomain: string;
  acmeEmail: string;
  domainDns?: string | undefined;
  ingressDns?: string | undefined;
  signIn?: unknown;
}

export interface TakeOverView extends ServerTakeOver {
  command?: string | undefined;
}

export interface ZoneView {
  zone: string;
  nameservers: string[];
  provider?: string | undefined;
  label?: string | undefined;
  problem?: string | undefined;
  credentials: boolean;
  setup?: string | undefined;
}

export type RecoveryKitState = 'none' | 'refused' | 'not-downloaded' | 'downloaded';

export interface ServerOrderView extends Omit<ServerOrder, 'sshPrivateKey' | 'setupCode' | 'signInEnv' | 'log' | 'signIn' | 'backupSecrets' | 'sealedRecoveryKit' | 'recoveryKitProblem' | 'takeOver'> {
  signIn: NonNullable<ServerOrder['signIn']>;
  takeOver?: TakeOverView | undefined;
  said: string;
  recoveryKit: RecoveryKitState;
  recoveryKitSaid?: string | undefined;
  hasSetupCode: boolean;
  hasSshKey: boolean;
  log?: string[] | undefined;
}

const recoveryKitStateOf = (order: ServerOrder): RecoveryKitState => {
  if (order.sealedRecoveryKit) return order.recoveryKitDownloadedAt ? 'downloaded' : 'not-downloaded';
  return order.recoveryKitProblem ? 'refused' : 'none';
};

export function viewOf(order: ServerOrder, withLog = false): ServerOrderView {
  const { log, recoveryKitProblem, ...rest } = order;
  return {
    ...(withoutOrderSecrets(rest) as Omit<ServerOrder, 'sshPrivateKey' | 'setupCode' | 'signInEnv' | 'log' | 'backupSecrets' | 'sealedRecoveryKit' | 'recoveryKitProblem'>),
    signIn: order.signIn ?? [],
    ...(order.takeOver ? { takeOver: { ...order.takeOver, ...(order.sshPublicKey ? { command: keyInstallCommand(order.sshPublicKey) } : {}) } } : {}),
    said: order.detail ?? STATE_SAID[order.state],
    recoveryKit: recoveryKitStateOf(order),
    ...(recoveryKitProblem ? { recoveryKitSaid: recoveryKitProblem } : {}),
    hasSetupCode: Boolean(order.setupCode) && !order.setupCodeShownAt,
    hasSshKey: Boolean(order.sshPrivateKey),
    ...(withLog ? { log: log ?? [] } : {}),
  };
}

export class ServerOrderService {
  private readonly fetchImpl: FetchLike;
  private readonly now: () => Date;
  private readonly dns: DnsProviders;

  constructor(private readonly deps: ServerOrderDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? (() => new Date());
    this.dns = deps.dns ?? new DnsProviders(this.fetchImpl);
  }

  private async ovh(ownerId: string): Promise<OvhClient> {
    const account = await this.deps.credentials.ovhAccountOf(ownerId);
    if (!account) throw new ServerOrderProblem(409, 'Add your OVHcloud keys under Settings › Connections first.');
    return new OvhClient(account, this.fetchImpl, this.deps.reporter);
  }

  private async credentialsFor(ownerId: string, provider: string): Promise<DnsCredentials> {
    const described = dnsProviderNamed(provider);
    const found = await this.deps.credentials.dnsCredentialsOf(ownerId, provider);
    if (!found) throw new ServerOrderProblem(409, `Add your ${described.label} credentials under Settings › Connections first. ${described.setup}`);
    return found;
  }

  private async providerFor(ownerId: string, zone: string, override: string | undefined): Promise<string> {
    const asked = override?.trim();
    const detected = asked ? undefined : await this.dns.detect(zone);
    const provider = asked || detected?.provider;
    if (!provider) throw new ServerOrderProblem(409, detected?.problem ?? `Koala cannot tell who serves ${zone}'s DNS`);
    try {
      await this.dns.zone(provider, await this.credentialsFor(ownerId, provider), zone);
    } catch (error) {
      if (error instanceof DnsProviderRefusal) throw new ServerOrderProblem(409, error.message);
      throw error;
    }
    return provider;
  }

  async zones(ownerId: string, zones: readonly string[]): Promise<ZoneView[]> {
    return Promise.all(zones.map(async (zone) => {
      const found = await this.dns.detect(zone.trim().toLowerCase());
      if (!found.provider) return { zone: found.zone, nameservers: found.nameservers, problem: found.problem, credentials: false };
      const described = dnsProviderNamed(found.provider);
      const credentials = Boolean(await this.deps.credentials.dnsCredentialsOf(ownerId, found.provider));
      return { zone: found.zone, nameservers: found.nameservers, provider: found.provider, label: described.label, credentials, ...(credentials ? {} : { setup: described.setup }) };
    }));
  }

  async priceCart(client: OvhClient, planCode: string, datacenter: string): Promise<{ cartId: string; quote: ServerQuote }> {
    const cart = await client.post<{ cartId: string }>('/order/cart', { ovhSubsidiary: client.subsidiary, description: 'Koala root' });
    try {
      await client.post(apiPath`/order/cart/${cart.cartId}/assign`);
      const item = await client.post<{ itemId: number }>(apiPath`/order/cart/${cart.cartId}/vps`, { planCode, duration: 'P1M', pricingMode: 'default', quantity: 1 });
      const required = await client.get<unknown>(apiPath`/order/cart/${cart.cartId}/item/${item.itemId}/requiredConfiguration`);
      for (const entry of configurationFor(required, { vps_datacenter: datacenter, vps_os: ROOT_OS })) {
        await client.post(apiPath`/order/cart/${cart.cartId}/item/${item.itemId}/configuration`, entry);
      }
      const options = mandatoryOptions(await client.get<unknown>(apiPath`/order/cart/${cart.cartId}/vps/options?planCode=${planCode}`));
      for (const option of options) {
        await client.post(apiPath`/order/cart/${cart.cartId}/vps/options`, { itemId: item.itemId, planCode: option.planCode, duration: 'P1M', pricingMode: 'default', quantity: 1 });
      }
      return { cartId: cart.cartId, quote: quoteFromCheckout(await client.get<unknown>(apiPath`/order/cart/${cart.cartId}/checkout`)) };
    } catch (error) {
      await client.delete(apiPath`/order/cart/${cart.cartId}`).catch(ignore('a cart that is never checked out buys nothing, and OVHcloud lets it expire'));
      throw error;
    }
  }

  async quoteAndDiscard(ownerId: string, planCode: string, datacenter: string): Promise<ServerQuote> {
    const client = await this.ovh(ownerId);
    const { cartId, quote } = await this.priceCart(client, planCode, datacenter);
    await client.delete(apiPath`/order/cart/${cartId}`);
    return quote;
  }

  private async rootAsked(ownerId: string, ask: Omit<TakeOverAsk, 'address'>, more: () => string | undefined): Promise<Pick<ServerOrder, 'domain' | 'ingressDomain' | 'acmeEmail' | 'dns' | 'signIn' | 'signInEnv'>> {
    const domain = ask.domain.trim().toLowerCase();
    const ingressDomain = ask.ingressDomain.trim().toLowerCase();
    const problem = rootDomainProblem(domain, ingressDomain);
    if (problem) throw new ServerOrderProblem(400, problem);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ask.acmeEmail.trim())) throw new ServerOrderProblem(400, 'Give an email address for the certificate authority.');
    const another = more();
    if (another) throw new ServerOrderProblem(400, another);
    const signIn = rootSignInEnv(ask.signIn);
    if ('problem' in signIn) throw new ServerOrderProblem(400, signIn.problem);
    const dns = { domain: await this.providerFor(ownerId, domain, ask.domainDns), ingress: await this.providerFor(ownerId, ingressDomain, ask.ingressDns) };
    return {
      domain,
      ingressDomain,
      acmeEmail: ask.acmeEmail.trim(),
      dns,
      signIn: signIn.chosen,
      ...(Object.keys(signIn.env).length ? { signInEnv: encryptValue(JSON.stringify(signIn.env), this.deps.dataKey) } : {}),
    };
  }

  async quote(ownerId: string, ask: QuoteAsk): Promise<ServerOrderView> {
    const asked = await this.rootAsked(ownerId, ask, () => (!ask.planCode.trim() || !ask.datacenter.trim() ? 'Pick a plan and a datacenter.' : undefined));
    const client = await this.ovh(ownerId);
    const { cartId, quote } = await this.priceCart(client, ask.planCode.trim(), ask.datacenter.trim());
    const at = this.now().toISOString();
    const order: ServerOrder = {
      id: randomUUID(),
      ownerId,
      provider: 'ovh',
      purpose: 'root',
      subsidiary: client.subsidiary,
      planCode: ask.planCode.trim(),
      planLabel: ask.planLabel.trim() || ask.planCode.trim(),
      datacenter: ask.datacenter.trim(),
      ...asked,
      cartId,
      quote,
      quotedAt: at,
      state: 'quoted',
      createdAt: at,
      updatedAt: at,
    };
    await this.deps.store.saveServerOrder(order);
    return viewOf(order);
  }

  async takeOver(ownerId: string, ask: TakeOverAsk): Promise<ServerOrderView> {
    const address = ask.address.trim();
    const asked = await this.rootAsked(ownerId, ask, () => {
      if (!address) return 'Name the server\'s public IPv4 address.';
      if (!/^\d+\.\d+\.\d+\.\d+$/.test(address)) return `${address} is not an IPv4 address; root's domains point at the server with A records, so name its public IPv4 address.`;
      return addressProblem(address);
    });
    if (!this.deps.makeKeypair) throw new Error('this process cannot make SSH keys');
    if (!this.deps.startFollowing) throw new Error('this process cannot start the order\'s workflow');
    const id = randomUUID();
    const keypair = await this.deps.makeKeypair(`koala-root-${id.slice(0, 8)}`);
    const at = this.now().toISOString();
    const order: ServerOrder = {
      id,
      ownerId,
      provider: 'ovh',
      purpose: 'root',
      takeOver: { address },
      ...asked,
      ip: address,
      sshPublicKey: keypair.publicKey.trim(),
      sshPrivateKey: encryptValue(keypair.privateKey, this.deps.dataKey),
      state: 'waiting-key',
      createdAt: at,
      updatedAt: at,
    };
    await this.deps.store.saveServerOrder(order);
    await this.log(id, [`taking over the server at ${address}; ${STATE_SAID['waiting-key']}`]);
    const workflowId = await this.deps.startFollowing(order);
    await this.deps.store.patchServerOrder(id, { workflowId });
    return viewOf((await this.deps.store.getServerOrder(id))!);
  }

  async keyInstalled(ownerId: string, id: string): Promise<ServerOrderView> {
    const order = await this.owned(ownerId, id);
    if (order.state !== 'waiting-key' || !order.workflowId) throw new ServerOrderProblem(409, `This order is ${STATE_SAID[order.state].toLowerCase()}, not waiting for the command on the server.`);
    if (!this.deps.signalOrder) throw new Error('this process cannot reach the order\'s workflow');
    await this.mark(id, 'checking-server');
    try {
      await this.deps.signalOrder(order.workflowId, 'keyInstalled');
    } catch (error) {
      await this.mark(id, 'waiting-key', order.detail);
      throw error;
    }
    return viewOf((await this.deps.store.getServerOrder(id))!, true);
  }

  async checkTakeOver(id: string, ssh: BootstrapSsh): Promise<{ done: boolean }> {
    const order = await this.order(id);
    if (!order.takeOver || !order.ip) throw new Error('this order takes over no server');
    const lines: string[] = [];
    const code = await ssh.run({ host: order.ip, privateKey: this.privateKeyOf(order) }, takeOverCheckScript, (line) => lines.push(line));
    const checked = takeOverCheckOf(lines, code, order.ip);
    if ('problem' in checked) {
      await this.mark(id, 'waiting-key', checked.problem);
      return { done: false };
    }
    await this.log(id, [`Koala signs in to ${order.ip} as root; it runs ${ROOT_OS} and holds ${order.ip}. Its host key is recorded, and Koala trusts only that key from now on.`]);
    await this.mark(id, 'dns', undefined, {
      takeOver: { ...order.takeOver, hostKey: checked.hostKey, checkedAt: this.now().toISOString() },
    });
    return { done: true };
  }

  private async owned(ownerId: string, id: string): Promise<ServerOrder> {
    const order = await this.deps.store.getServerOrder(id);
    if (!order || order.ownerId !== ownerId) throw new ServerOrderProblem(404, 'No such server order');
    return order;
  }

  async list(ownerId: string): Promise<ServerOrderView[]> {
    return (await this.deps.store.getServerOrders(ownerId)).map((order) => viewOf(order));
  }

  async get(ownerId: string, id: string): Promise<ServerOrderView> {
    return viewOf(await this.owned(ownerId, id), true);
  }

  async buy(ownerId: string, id: string, confirmedTotal: unknown): Promise<ServerOrderView> {
    const order = await this.owned(ownerId, id);
    if (order.state !== 'quoted' || !order.cartId || !order.quote) throw new ServerOrderProblem(409, `This order is ${STATE_SAID[order.state].toLowerCase()}, so it cannot be bought.`);
    if (typeof confirmedTotal !== 'number' || !Number.isFinite(confirmedTotal)) throw new ServerOrderProblem(400, 'Send the total you confirmed as "confirmedTotal".');
    const client = await this.ovh(ownerId);
    const now = quoteFromCheckout(await client.get<unknown>(apiPath`/order/cart/${order.cartId}/checkout`));
    const changed = priceChangeProblem(order.quote, now, confirmedTotal);
    if (changed) throw new ServerOrderProblem(409, changed);
    const bought = await client.post<{ orderId: number }>(apiPath`/order/cart/${order.cartId}/checkout`, { autoPayWithPreferredPaymentMethod: true, waiveRetractationPeriod: true });
    const saved = await this.deps.store.patchServerOrder(id, { state: 'bought', orderId: bought.orderId, boughtAt: this.now().toISOString(), cartId: undefined, detail: undefined });
    await this.deps.store.appendServerOrderLog(id, [`bought: OVHcloud order ${bought.orderId}, ${order.quote.withTax} ${order.quote.currency} charged to your OVHcloud account's payment method`]);
    if (this.deps.startFollowing && saved) {
      const workflowId = await this.deps.startFollowing(saved);
      await this.deps.store.patchServerOrder(id, { workflowId });
    }
    return viewOf((await this.deps.store.getServerOrder(id))!);
  }

  async cancel(ownerId: string, id: string): Promise<ServerOrderView> {
    const order = await this.owned(ownerId, id);
    if (order.state === 'quoted') {
      if (order.cartId) await (await this.ovh(ownerId)).delete(apiPath`/order/cart/${order.cartId}`).catch(ignore('a cart that is never checked out buys nothing, and OVHcloud lets it expire'));
      await this.deps.store.patchServerOrder(id, { state: 'quote-cancelled', cartId: undefined, detail: undefined });
      return viewOf((await this.deps.store.getServerOrder(id))!);
    }
    if (FOLLOWING.includes(order.state) && order.workflowId && this.deps.stopFollowing) {
      await this.deps.stopFollowing(order.workflowId);
      return viewOf(order);
    }
    throw new ServerOrderProblem(409, `This order is ${STATE_SAID[order.state].toLowerCase()}; there is nothing to cancel here.`);
  }

  async setupCode(ownerId: string, id: string): Promise<string> {
    const order = await this.owned(ownerId, id);
    if (!order.setupCode) throw new ServerOrderProblem(404, 'Root has not given a setup code yet.');
    if (order.setupCodeShownAt) throw new ServerOrderProblem(410, `The setup code was shown at ${order.setupCodeShownAt}. It is ADMIN_SETUP_CODE in /opt/nowrinkles/apps/backend/.env on the server.`);
    await this.deps.store.patchServerOrder(id, { setupCodeShownAt: this.now().toISOString() });
    return decryptValue(order.setupCode, this.deps.dataKey);
  }

  targetOf(order: ServerOrder): { host: string; privateKey: string; hostKey?: string | undefined } {
    if (!order.ip) throw new Error('the server has no address yet');
    return { host: order.ip, privateKey: this.privateKeyOf(order), ...(order.takeOver?.hostKey ? { hostKey: order.takeOver.hostKey } : {}) };
  }

  async sshKey(ownerId: string, id: string): Promise<{ privateKey: string; host?: string | undefined }> {
    const order = await this.owned(ownerId, id);
    return { privateKey: this.privateKeyOf(order), host: order.ip };
  }

  async order(id: string): Promise<ServerOrder> {
    const order = await this.deps.store.getServerOrder(id);
    if (!order) throw new Error(`no server order ${id}`);
    return order;
  }

  async mark(id: string, state: ServerOrderState, detail?: string, extra: Partial<ServerOrder> = {}): Promise<void> {
    await this.deps.store.patchServerOrder(id, { ...extra, state, detail });
    await this.log(id, [detail ?? STATE_SAID[state]]);
  }

  async log(id: string, lines: readonly string[]): Promise<void> {
    await this.deps.store.appendServerOrderLog(id, lines.map((line) => `${this.now().toISOString().slice(11, 19)} ${line}`));
  }

  async follow(id: string): Promise<{ delivered: boolean }> {
    const order = await this.order(id);
    if (!order.orderId) throw new Error('this order was never bought');
    const client = await this.ovh(order.ownerId);
    const status = await client.get<string>(apiPath`/me/order/${order.orderId}/status`);
    const state = orderStateOf(status);
    if (state === 'failed') throw new ServerOrderProblem(409, `OVHcloud ${status === 'cancelled' ? 'cancelled' : 'is cancelling'} order ${order.orderId}; nothing more will happen here.`);
    if (state === 'installing-key') {
      const object = await client.get<{ id?: string; type?: string }>(apiPath`/me/order/${order.orderId}/associatedObject`);
      if (!object.id) return { delivered: false };
      if (order.state !== 'installing-key' || order.serviceName !== object.id) await this.mark(id, 'installing-key', undefined, { serviceName: object.id });
      return { delivered: true };
    }
    const next = state === 'unknown' ? order.state : state;
    if (next !== order.state) await this.mark(id, next);
    return { delivered: false };
  }

  async rebuild(id: string, keypair: { publicKey: string; privateKey: string }): Promise<{ ip: string }> {
    const order = await this.order(id);
    if (!order.serviceName) throw new Error('the server is not delivered yet');
    const client = await this.ovh(order.ownerId);
    const images = await client.get<string[]>(apiPath`/vps/${order.serviceName}/images/available`);
    const offered: { id: string; name: string }[] = [];
    for (const candidate of images) {
      const image = await client.get<{ id?: string; name?: string }>(apiPath`/vps/${order.serviceName}/images/available/${candidate}`);
      if (typeof image.name === 'string') offered.push({ id: image.id ?? candidate, name: image.name });
    }
    const chosen = matchingRootOs(offered.map((image) => image.name));
    const imageId = chosen ? offered.find((image) => image.name === chosen)?.id : undefined;
    if (!imageId) throw new ServerOrderProblem(409, `OVHcloud offers no ${ROOT_OS} image for ${order.serviceName}.`);
    await client.post(apiPath`/vps/${order.serviceName}/rebuild`, { imageId, publicSshKey: keypair.publicKey.trim(), doNotSendPassword: true });
    const ips = await client.get<string[]>(apiPath`/vps/${order.serviceName}/ips`);
    const ip = ips.find((address) => /^\d+\.\d+\.\d+\.\d+$/.test(address));
    if (!ip) throw new ServerOrderProblem(409, `OVHcloud lists no IPv4 address for ${order.serviceName}.`);
    await this.mark(id, 'waiting-ssh', undefined, {
      ip,
      sshPublicKey: keypair.publicKey.trim(),
      sshPrivateKey: encryptValue(keypair.privateKey, this.deps.dataKey),
    });
    return { ip };
  }

  async pointDomains(id: string): Promise<{ done: boolean; refused: string[] }> {
    const order = await this.order(id);
    if (!order.ip) throw new Error('the server has no address yet');
    if (order.state !== 'dns') await this.mark(id, 'dns');
    let pointed: { lines: string[]; refused: string[] };
    try {
      pointed = await this.dns.pointRoot({
        domain: order.domain, ingressDomain: order.ingressDomain, ip: order.ip, providers: order.dns,
        credentialsOf: (provider) => this.credentialsFor(order.ownerId, provider),
      });
    } catch (error) {
      if (error instanceof DnsProviderRefusal) throw new ServerOrderProblem(409, error.message);
      throw error;
    }
    await this.log(id, pointed.lines);
    if (pointed.refused.length) await this.mark(id, 'dns', pointed.refused.join(' '));
    return { done: pointed.refused.length === 0, refused: pointed.refused };
  }

  async releaseToInstall(id: string): Promise<string | undefined> {
    const release = newestRelease(this.deps.lsRemote ? await this.deps.lsRemote() : '');
    if (!release) await this.mark(id, 'waiting-release', 'No signed Koala release to install yet; this carries on once one is published.');
    return release;
  }

  async dnsFor(id: string): Promise<{ domainDns: string; ingressDns: string; env: Record<string, string> }> {
    const order = await this.order(id);
    const env: Record<string, string> = {};
    for (const provider of new Set([order.dns.domain, order.dns.ingress])) {
      const described = dnsProviderNamed(provider);
      const found = credentialEnvOf(described, await this.credentialsFor(order.ownerId, provider));
      if (!found) throw new ServerOrderProblem(409, `The ${described.label} credentials are incomplete under Settings › Connections; add them again and the install carries on.`);
      Object.assign(env, found);
    }
    return { domainDns: order.dns.domain, ingressDns: order.dns.ingress, env };
  }

  signInProviders(domain: string | undefined): RootSignInProvider[] {
    return rootSignInProviders(domain);
  }

  async signInFor(id: string): Promise<Record<string, string>> {
    const order = await this.order(id);
    if (!order.signInEnv) return {};
    return JSON.parse(decryptValue(order.signInEnv, this.deps.dataKey)) as Record<string, string>;
  }

  privateKeyOf(order: ServerOrder): string {
    if (!order.sshPrivateKey) throw new ServerOrderProblem(404, 'This server has no key from Koala yet.');
    return decryptValue(order.sshPrivateKey, this.deps.dataKey);
  }

  async bootstrap(id: string, release: string, ssh: BootstrapSsh): Promise<void> {
    const order = await this.order(id);
    if (!order.ip) throw new Error('the server has no address yet');
    const dns = await this.dnsFor(id);
    const signInEnv = await this.signInFor(id);
    const secrets = [...Object.values(dns.env), ...signInSecretsOf(signInEnv)];
    const target = this.targetOf(order);
    await this.mark(id, 'bootstrapping', `Installing Koala's root (${release}) on ${order.ip}`, { release });
    let buffered: string[] = [];
    let readyMarked = false;
    const flush = async () => {
      const lines = buffered;
      buffered = [];
      await this.log(id, lines);
    };
    let flushing = Promise.resolve();
    const code = await ssh.run(target, bootstrapScript({ release, domain: order.domain, ingressDomain: order.ingressDomain, acmeEmail: order.acmeEmail, domainDns: dns.domainDns, ingressDns: dns.ingressDns, dnsEnv: dns.env, signInEnv }, ssh.installer), (line) => {
      if (line.includes(READY_MARK)) { readyMarked = true; return; }
      buffered.push(redacted(line, secrets).replace(SETUP_CODE_SHAPE, '••••'));
      if (buffered.length >= LOG_BATCH) flushing = flushing.then(flush);
    });
    await flushing;
    await flush();
    if (code !== 0 || !readyMarked) throw new ServerOrderProblem(500, `Installing root ended with ${code}; the log above says where. Fix it on the server or in its DNS, then retry from the order.`);
    const setupCode = setupCodeFrom(await ssh.read(target, "grep '^ADMIN_SETUP_CODE=' /opt/nowrinkles/apps/backend/.env"));
    if (Object.keys(signInEnv).length) {
      const missing = missingFromEnvFile(await ssh.read(target, "grep -oE '^[A-Z][A-Z0-9_]*=' /opt/nowrinkles/apps/backend/.env"), signInEnv);
      await this.log(id, [missing.length
        ? `${release} did not write ${missing.join(', ')} into root's .env, so root offers passwords only until they are added there by hand and nowrinkles.service is restarted (docs/runbook.md, Sign-in providers)`
        : `root offers sign-in with ${(order.signIn ?? []).map((provider) => provider.label).join(', ')} beside passwords`]);
    }
    await this.ready(id, setupCode, release);
  }

  async ready(id: string, setupCode: string | undefined, release: string): Promise<void> {
    await this.mark(id, 'ready', `Root is running at https://app.${(await this.order(id)).domain}, on ${release}.`, {
      release,
      ...(setupCode ? { setupCode: encryptValue(setupCode, this.deps.dataKey) } : {}),
      backups: { state: 'making', said: 'Setting up root\'s backups next', at: this.now().toISOString() },
    });
  }

  private async noteBackups(id: string, backups: Omit<ServerBackups, 'at'>): Promise<void> {
    await this.deps.store.patchServerOrder(id, { backups: { ...backups, at: this.now().toISOString() } });
    await this.log(id, [`backups: ${backups.said}`]);
  }

  private keptBackup(order: ServerOrder): { made: MadeBackup; password: string } | undefined {
    return order.backupSecrets ? JSON.parse(decryptValue(order.backupSecrets, this.deps.dataKey)) as { made: MadeBackup; password: string } : undefined;
  }

  async provisionBackups(id: string, ssh: BootstrapSsh): Promise<{ done: boolean }> {
    const order = await this.order(id);
    if (!order.ip) throw new Error('the server has no address yet');
    if (order.backups?.state === 'on' || order.backups?.state === 'refused') return { done: true };
    if (!this.deps.backupTargets) throw new Error('this process was not given the backup targets');
    const target = this.deps.backupTargets.named(order.provider);
    let kept = this.keptBackup(order);
    try {
      if (!kept) {
        const made = await target.create(order.ownerId, `root-${order.id}`);
        kept = { made, password: randomBytes(32).toString('hex') };
        await this.deps.store.patchServerOrder(id, { backupSecrets: encryptValue(JSON.stringify(kept), this.deps.dataKey) });
        await this.log(id, [`backups: made bucket ${made.place.bucket} in ${target.label} (${made.place.region})`]);
      }
      await target.check(kept.made);
    } catch (error) {
      if (!(error instanceof BackupTargetRefusal)) throw error;
      await this.noteBackups(id, { state: error.waits ? 'waiting' : 'refused', said: error.message });
      return { done: !error.waits };
    }
    const settings = backupEnvOf(kept.made, kept.password);
    const secrets = [settings.BACKUP_PASSWORD, settings.AWS_SECRET_ACCESS_KEY];
    const lines: string[] = [];
    const code = await ssh.run(this.targetOf(order), backupInstallScript(settings), (line) => lines.push(redacted(line, secrets)));
    if (code === 255) throw new Error(`the SSH connection to ${order.ip} was lost while setting up backups`);
    await this.log(id, lines.map((line) => `backups: ${line.trim()}`));
    const repository = resticRepositoryOf(kept.made.place);
    const snapshot = firstSnapshotOf(lines);
    if (code !== 0 || !snapshot) {
      await this.noteBackups(id, { state: 'refused', repository, said: `The first backup on root ended with ${code}${code === 0 ? ' but named no snapshot' : ''}; the log above says why. Fix it on the server and run scripts/root-node/backup.sh there.` });
      return { done: true };
    }
    await this.noteBackups(id, { state: 'on', repository, firstSnapshot: snapshot, said: `Backups are on: every night at 03:30 to ${repository}, checked every Sunday. The first is snapshot ${snapshot}.` });
    return { done: true };
  }

  async backupsAgain(ownerId: string, id: string): Promise<ServerOrderView> {
    const order = await this.owned(ownerId, id);
    if (order.backups?.state !== 'waiting' || !order.workflowId) throw new ServerOrderProblem(409, 'Root\'s backups are not waiting on you, so there is nothing to try again.');
    if (!this.deps.signalOrder) throw new Error('this process cannot reach the order\'s workflow');
    await this.deps.signalOrder(order.workflowId, 'backupsAgain');
    await this.noteBackups(id, { state: 'making', said: 'Trying root\'s backups again, as you asked' });
    return viewOf((await this.deps.store.getServerOrder(id))!, true);
  }

  async makeRecoveryKit(id: string, ssh: BootstrapSsh): Promise<void> {
    const order = await this.order(id);
    if (order.sealedRecoveryKit) return;
    if (!order.ip) throw new Error('the server has no address yet');
    const read = envValuesOf(await ssh.read(this.targetOf(order), irreplaceableReadCommand(IRREPLACEABLE_ROOT_SETTINGS)), IRREPLACEABLE_ROOT_SETTINGS);
    if ('missing' in read) {
      const said = `Root's .env holds no ${read.missing.join(', ')}, so Koala made no recovery kit; ${order.release ?? 'this release'} did not install root as it should.`;
      await this.deps.store.patchServerOrder(id, { recoveryKitProblem: said });
      await this.log(id, [`recovery kit: ${said}`]);
      return;
    }
    const kept = order.backups?.state === 'on' ? this.keptBackup(order) : undefined;
    const madeAt = this.now().toISOString();
    const kit: RecoveryKit = {
      format: RECOVERY_KIT_FORMAT,
      version: RECOVERY_KIT_VERSION,
      domain: order.domain,
      release: order.release ?? '',
      madeAt,
      settings: read.values,
      ...(kept ? { backup: backupEnvOf(kept.made, kept.password) } : {}),
    };
    await this.deps.store.patchServerOrder(id, { sealedRecoveryKit: encryptValue(JSON.stringify(kit), this.deps.dataKey), recoveryKitMadeAt: madeAt, recoveryKitProblem: undefined });
    await this.log(id, [`recovery kit: made with ${IRREPLACEABLE_ROOT_SETTINGS.join(', ')}${kept ? ' and the backup settings' : '; it holds no backup settings, since backups are not on'}. Download it from this order and keep it apart from the server.`]);
  }

  async recoveryKit(ownerId: string, id: string): Promise<{ fileName: string; text: string }> {
    const order = await this.owned(ownerId, id);
    if (!order.sealedRecoveryKit) throw new ServerOrderProblem(404, order.recoveryKitProblem ?? 'Root\'s recovery kit is not made yet; it is made once root\'s backups are set up.');
    if (!order.recoveryKitDownloadedAt) await this.deps.store.patchServerOrder(id, { recoveryKitDownloadedAt: this.now().toISOString() });
    const text = decryptValue(order.sealedRecoveryKit, this.deps.dataKey);
    return { fileName: recoveryKitFileName(order.domain, order.recoveryKitMadeAt ?? (JSON.parse(text) as RecoveryKit).madeAt), text: `${JSON.stringify(JSON.parse(text), null, 2)}\n` };
  }

  async stopped(id: string): Promise<void> {
    const order = await this.order(id);
    if (!FOLLOWING.includes(order.state)) return;
    const after = order.takeOver
      ? takeOverStoppedSaid(order.takeOver.address, order.sshPublicKey)
      : order.orderId ? `The server was bought (OVHcloud order ${order.orderId}); to stop paying for it, terminate it in OVHcloud's control panel, which emails you a confirmation link and ends it at the end of the month paid for.` : '';
    await this.mark(id, 'stopped', `Koala stopped following this order. ${after}`.trim());
  }

  async failed(id: string, reason: string): Promise<void> {
    if ((await this.order(id)).state === 'ready') {
      await this.log(id, [`root is running, but checking its mail stopped: ${reason}`]);
      return;
    }
    await this.mark(id, 'failed', reason);
  }

  private async noteReverseDns(order: ServerOrder, state: ReverseDnsState, why?: string): Promise<{ done: boolean }> {
    const name = mailHostOf(order.domain);
    const said = reverseDnsSaid(state, order.ip!, name, why);
    if (order.reverseDns?.said !== said) {
      await this.deps.store.patchServerOrder(order.id, { reverseDns: { ip: order.ip!, name, state, said, at: this.now().toISOString() } });
      await this.log(order.id, [`reverse DNS: ${said}`]);
    }
    return { done: state !== 'waiting' };
  }

  async setReverseDns(id: string): Promise<{ done: boolean }> {
    const order = await this.order(id);
    if (!order.ip) throw new Error('the server has no address yet');
    const name = mailHostOf(order.domain);
    let pointed: string[];
    try {
      const zone = await this.dns.zone(order.dns.domain, await this.credentialsFor(order.ownerId, order.dns.domain), order.domain);
      pointed = (await zone.list('A', name)).map((record) => record.content);
    } catch (error) {
      if (error instanceof DnsProviderRefusal || error instanceof ServerOrderProblem) return this.noteReverseDns(order, 'refused', `Koala could not read ${order.domain}'s records: ${error.message}`);
      throw error;
    }
    if (!pointed.includes(order.ip)) {
      return this.noteReverseDns(order, 'refused', pointed.length ? `${name} points at ${pointed.join(', ')}, not ${order.ip}` : `${order.domain} has no A record for ${name}`);
    }
    const account = order.takeOver ? await this.deps.credentials.ovhAccountOf(order.ownerId) : undefined;
    if (order.takeOver && !account) return this.noteReverseDns(order, 'yours', 'no OVHcloud keys are saved under Settings › Connections to set it with');
    const client = account ? new OvhClient(account, this.fetchImpl, this.deps.reporter) : await this.ovh(order.ownerId);
    try {
      const listed = await client.get<unknown>(apiPath`/ip?ip=${order.ip}`);
      const held = Array.isArray(listed) && listed.length > 0;
      if (order.takeOver && !held) return this.noteReverseDns(order, 'yours', `your OVHcloud account holds no IP block with ${order.ip}`);
      const block = ipBlockFor(listed, order.ip);
      if (!block) return this.noteReverseDns(order, 'refused', `OVHcloud lists no IP block holding ${order.ip} on this account`);
      const current = await client.get<{ reverse?: string }>(reverseDnsPath(block, order.ip)).catch((error: unknown) => {
        if (error instanceof OvhError && error.status === 404) return undefined;
        throw error;
      });
      if (samePtr(current?.reverse, name)) return this.noteReverseDns(order, 'already');
      await client.post(reverseDnsPath(block), { ipReverse: order.ip, reverse: ptrValue(name) });
      return this.noteReverseDns(order, 'set');
    } catch (error) {
      if (!(error instanceof OvhError)) throw error;
      if (error.status < 500 && forwardNotSeen(error.message)) return this.noteReverseDns(order, 'waiting', error.message);
      if (error.status >= 500) throw error;
      return this.noteReverseDns(order, 'refused', error.message);
    }
  }

  async recordMailCheck(id: string, output: string | undefined): Promise<void> {
    const check = output === undefined ? undefined : mailCheckFrom(output);
    if (!check) {
      await this.log(id, ['mail: this release cannot check root\'s mail yet; root\'s admin page checks it once root runs a release that can']);
      return;
    }
    const mail = mailReport(check);
    await this.deps.store.patchServerOrder(id, { mail });
    const { problems } = mail;
    await this.log(id, mail.lines.map((line) => `mail: ${line.mark === 'ok' ? '✓' : line.mark === 'problem' ? '!' : '?'} ${line.said}`));
    await this.log(id, [problems.length ? `mail: ${problems.length} thing${problems.length === 1 ? '' : 's'} to fix before root's mail is relied on` : 'mail: root is ready to send']);
  }
}
