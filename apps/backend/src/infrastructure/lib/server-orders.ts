import type { WantedRecord } from './dns-plan.js';
import type { ServerReverseDns } from './reverse-dns.js';
import type { MailReport } from '../../platform/index.js';
import { isDomainName, type RootSignInChoice } from './root-sign-in.js';
import { BACKUP_SETTINGS, type BackupSettings } from './backup-targets.js';

export type ServerOrderState =
  | 'quoted'
  | 'quote-cancelled'
  | 'bought'
  | 'paying'
  | 'waiting-check'
  | 'delivering'
  | 'installing-key'
  | 'waiting-key'
  | 'checking-server'
  | 'waiting-ssh'
  | 'dns'
  | 'waiting-release'
  | 'bootstrapping'
  | 'ready'
  | 'failed'
  | 'stopped';

export interface ServerQuoteLine {
  description: string;
  amount: number;
}

export interface ServerQuote {
  currency: string;
  withoutTax: number;
  tax: number;
  withTax: number;
  monthly: number;
  setupFee: number;
  lines: ServerQuoteLine[];
  contracts: { name: string; url: string }[];
}

export type OrderStart = 'buy' | 'take-over';

export interface ServerTakeOver {
  address: string;
  hostKey?: string | undefined;
  checkedAt?: string | undefined;
}

export interface ServerOrder {
  id: string;
  ownerId: string;
  provider: 'ovh';
  purpose: 'root';
  takeOver?: ServerTakeOver | undefined;
  subsidiary?: string | undefined;
  planCode?: string | undefined;
  planLabel?: string | undefined;
  datacenter?: string | undefined;
  domain: string;
  ingressDomain: string;
  acmeEmail: string;
  dns: { domain: string; ingress: string };
  signIn?: RootSignInChoice[] | undefined;
  signInEnv?: string | undefined;
  cartId?: string | undefined;
  quote?: ServerQuote | undefined;
  quotedAt?: string | undefined;
  orderId?: number | undefined;
  boughtAt?: string | undefined;
  serviceName?: string | undefined;
  ip?: string | undefined;
  release?: string | undefined;
  state: ServerOrderState;
  detail?: string | undefined;
  log?: string[] | undefined;
  sshPublicKey?: string | undefined;
  sshPrivateKey?: string | undefined;
  setupCode?: string | undefined;
  setupCodeShownAt?: string | undefined;
  workflowId?: string | undefined;
  reverseDns?: ServerReverseDns | undefined;
  mail?: MailReport | undefined;
  backups?: ServerBackups | undefined;
  backupSecrets?: string | undefined;
  sealedRecoveryKit?: string | undefined;
  recoveryKitMadeAt?: string | undefined;
  recoveryKitDownloadedAt?: string | undefined;
  recoveryKitProblem?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export const SERVER_ORDER_LOG_LINES = 2000;

export const ORDER_SECRET_FIELDS = ['sshPrivateKey', 'setupCode', 'signInEnv', 'backupSecrets', 'sealedRecoveryKit'] as const satisfies readonly (keyof ServerOrder)[];

const ORDER_SECRETS = new Set<string>(ORDER_SECRET_FIELDS);

export function withoutOrderSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutOrderSecrets);
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !ORDER_SECRETS.has(key)).map(([key, inner]) => [key, withoutOrderSecrets(inner)]));
}

export const rootNodeWorkflowId = (orderId: string): string => `root-node-${orderId}`;

export const FOLLOWING: readonly ServerOrderState[] = ['bought', 'paying', 'waiting-check', 'delivering', 'installing-key', 'waiting-key', 'checking-server', 'waiting-ssh', 'dns', 'waiting-release', 'bootstrapping'];

export const STATE_SAID: Record<ServerOrderState, string> = {
  quoted: 'Priced, waiting for you to buy or cancel',
  'quote-cancelled': 'Cancelled before buying; nothing was charged',
  bought: 'Bought; OVHcloud is taking the order',
  paying: 'Waiting for OVHcloud to take the payment',
  'waiting-check': 'Waiting for OVHcloud to check the order (a first order can take 24–48 hours, and OVHcloud may email you for documents)',
  delivering: 'OVHcloud is delivering the server',
  'installing-key': 'Reinstalling the server with AlmaLinux 10 and Koala\'s SSH key',
  'waiting-key': 'Waiting for you to run the command below on the server as root, then press "I ran it"',
  'checking-server': 'Signing in to the server with Koala\'s key and checking it',
  'waiting-ssh': 'Waiting for the server to answer on SSH',
  dns: 'Pointing the domains at the server',
  'waiting-release': 'Waiting for a signed Koala release to install',
  bootstrapping: 'Installing Koala\'s root on the server',
  ready: 'Root is running',
  failed: 'Stopped on a problem',
  stopped: 'No longer followed',
};

interface OvhPrice { value?: unknown; currencyCode?: unknown }
interface OvhCheckout {
  prices?: { withoutTax?: OvhPrice; tax?: OvhPrice; withTax?: OvhPrice };
  details?: { description?: unknown; detailType?: unknown; totalPrice?: OvhPrice }[];
  contracts?: { name?: unknown; url?: unknown }[];
}

const amountOf = (price: OvhPrice | undefined): number => {
  const value = Number(price?.value);
  return Number.isFinite(value) ? value : 0;
};

const cents = (n: number): number => Math.round(n * 100) / 100;

export function quoteFromCheckout(checkout: unknown): ServerQuote {
  const order = (checkout ?? {}) as OvhCheckout;
  const currency = String(order.prices?.withTax?.currencyCode ?? order.prices?.withoutTax?.currencyCode ?? '');
  if (!currency) throw new Error('OVHcloud priced the cart without a currency');
  const details = order.details ?? [];
  const lines = details.map((detail) => ({ description: String(detail.description ?? ''), amount: cents(amountOf(detail.totalPrice)) }));
  const setupFee = cents(details.filter((detail) => detail.detailType === 'INSTALLATION').reduce((sum, detail) => sum + amountOf(detail.totalPrice), 0));
  const monthly = cents(details.filter((detail) => detail.detailType !== 'INSTALLATION').reduce((sum, detail) => sum + amountOf(detail.totalPrice), 0));
  return {
    currency,
    withoutTax: cents(amountOf(order.prices?.withoutTax)),
    tax: cents(amountOf(order.prices?.tax)),
    withTax: cents(amountOf(order.prices?.withTax)),
    monthly,
    setupFee,
    lines,
    contracts: (order.contracts ?? []).flatMap((contract) => (typeof contract.name === 'string' && typeof contract.url === 'string' ? [{ name: contract.name, url: contract.url }] : [])),
  };
}

export function priceChangeProblem(quoted: ServerQuote, now: ServerQuote, confirmed: number): string | undefined {
  if (confirmed !== quoted.withTax) return `You confirmed ${confirmed} ${quoted.currency}, but the quote shown was ${quoted.withTax} ${quoted.currency}; price it again.`;
  if (now.currency !== quoted.currency || now.withTax !== quoted.withTax) {
    return `OVHcloud now prices this at ${now.withTax} ${now.currency}, not the ${quoted.withTax} ${quoted.currency} you confirmed; nothing was bought. Price it again.`;
  }
  return undefined;
}

interface OptionDefinition { planCode?: unknown; family?: unknown; mandatory?: unknown; prices?: { duration?: unknown; pricingMode?: unknown; price?: OvhPrice }[] }

export interface ChosenOption { planCode: string; family: string; amount: number }

export function mandatoryOptions(definitions: unknown, duration = 'P1M', pricingMode = 'default'): ChosenOption[] {
  const all = (Array.isArray(definitions) ? definitions : []) as OptionDefinition[];
  const families = new Map<string, ChosenOption[]>();
  for (const definition of all) {
    if (definition.mandatory !== true || typeof definition.planCode !== 'string') continue;
    const family = String(definition.family ?? definition.planCode);
    const price = (definition.prices ?? []).find((entry) => entry.duration === duration && entry.pricingMode === pricingMode);
    if (!price) continue;
    families.set(family, [...(families.get(family) ?? []), { planCode: definition.planCode, family, amount: amountOf(price.price) }]);
  }
  const missing = [...new Set(all.filter((definition) => definition.mandatory === true).map((definition) => String(definition.family ?? definition.planCode)))]
    .filter((family) => !families.has(family));
  if (missing.length) throw new Error(`OVHcloud offers no ${duration} price for the mandatory option${missing.length === 1 ? '' : 's'} ${missing.join(', ')}`);
  return [...families.values()].map((options) => [...options].sort((a, b) => a.amount - b.amount || a.planCode.localeCompare(b.planCode))[0]!);
}

interface RequiredConfiguration { label?: unknown; required?: unknown; allowedValues?: unknown }

export const ROOT_OS = 'AlmaLinux 10';

export function matchingRootOs(offered: readonly string[]): string | undefined {
  const exact = offered.find((name) => name === ROOT_OS);
  return exact ?? offered.find((name) => /^almalinux[\s_-]+10(?:\b|\.)/i.test(name.trim()));
}

export function configurationFor(required: unknown, wanted: Record<string, string>): { label: string; value: string }[] {
  const items = (Array.isArray(required) ? required : []) as RequiredConfiguration[];
  const out: { label: string; value: string }[] = [];
  for (const item of items) {
    const label = String(item.label ?? '');
    const value = wanted[label];
    if (value === undefined) {
      if (item.required === true) throw new Error(`OVHcloud asks for "${label}", which Koala does not know how to answer`);
      continue;
    }
    const allowed = Array.isArray(item.allowedValues) ? item.allowedValues.map(String) : undefined;
    let chosen = value;
    if (allowed && allowed.length && !allowed.includes(value)) {
      const matched = label === 'vps_os' && value === ROOT_OS ? matchingRootOs(allowed) : undefined;
      if (!matched) throw new Error(`OVHcloud does not offer ${label} "${value}" for this plan; it offers ${allowed.join(', ')}`);
      chosen = matched;
    }
    out.push({ label, value: chosen });
  }
  for (const [label, value] of Object.entries(wanted)) if (!out.some((entry) => entry.label === label)) out.push({ label, value });
  return out;
}

export function orderStateOf(status: string): ServerOrderState | 'unknown' {
  switch (status) {
    case 'notPaid': return 'paying';
    case 'checking':
    case 'documentsRequested': return 'waiting-check';
    case 'delivering': return 'delivering';
    case 'delivered': return 'installing-key';
    case 'cancelled':
    case 'cancelling': return 'failed';
    default: return 'unknown';
  }
}

export interface RootDnsRecord {
  zone: string;
  wanted: WantedRecord;
}

const pointedAt = (name: string, ip: string): WantedRecord => ({
  type: 'A',
  name,
  content: ip,
  onConflict: 'refuse',
  why: `${name} points at the new root (DNS only)`,
  kept: `${name} already points at ${ip}`,
  refused: (found) => `${name} already points at ${found.map((record) => record.content).join(', ')}; Koala does not change a record it did not make. Point it at ${ip} (DNS only) or delete it, and the install carries on.`,
});

export function rootDnsRecords(domain: string, ingressDomain: string, ip: string): RootDnsRecord[] {
  return [
    { zone: domain, wanted: pointedAt(`app.${domain}`, ip) },
    { zone: domain, wanted: pointedAt(`mesh.${domain}`, ip) },
    { zone: ingressDomain, wanted: pointedAt(`*.${ingressDomain}`, ip) },
  ];
}

export function newestRelease(lsRemote: string): string | undefined {
  const tags = lsRemote.split('\n')
    .map((line) => /refs\/tags\/(v\d{4}\.\d{2}\.\d{2}(?:-\d+)?)$/.exec(line.trim())?.[1])
    .filter((tag): tag is string => Boolean(tag));
  const key = (tag: string) => {
    const [, date = '', n = '0'] = /^v(\d{4}\.\d{2}\.\d{2})(?:-(\d+))?$/.exec(tag) ?? [];
    return `${date}.${n.padStart(4, '0')}`;
  };
  return [...new Set(tags)].sort((a, b) => key(b).localeCompare(key(a)))[0];
}

export const KOALA_REPOSITORY = 'https://github.com/Luno89/provisioning.git';

export interface BootstrapInputs {
  release: string;
  domain: string;
  ingressDomain: string;
  acmeEmail: string;
  domainDns: string;
  ingressDns: string;
  dnsEnv: Readonly<Record<string, string>>;
  signInEnv?: Readonly<Record<string, string>> | undefined;
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

export function bootstrapScript(inputs: BootstrapInputs, installer: string): string {
  const credentials = Object.entries({ ...inputs.dnsEnv, ...(inputs.signInEnv ?? {}) }).map(([name, value]) => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error(`${name} is not an environment variable name`);
    return `export ${name}=${shellQuote(value)}`;
  });
  return [
    'set -euo pipefail',
    `export RELEASE=${shellQuote(inputs.release)} DOMAIN=${shellQuote(inputs.domain)} INGRESS_DOMAIN=${shellQuote(inputs.ingressDomain)} ACME_EMAIL=${shellQuote(inputs.acmeEmail)}`,
    `export DOMAIN_DNS=${shellQuote(inputs.domainDns)} INGRESS_DNS=${shellQuote(inputs.ingressDns)}`,
    ...credentials,
    installer.trimEnd(),
  ].join('\n');
}

export const READY_MARK = 'KOALA-ROOT-READY';

export function setupCodeFrom(envText: string): string | undefined {
  const value = /^ADMIN_SETUP_CODE=(.+)$/m.exec(envText)?.[1]?.trim();
  return value || undefined;
}

export function redacted(line: string, secrets: readonly string[]): string {
  return secrets.filter((secret) => secret.length >= 6).reduce((out, secret) => out.split(secret).join('••••'), line);
}

export function rootDomainProblem(domain: string, ingressDomain: string): string | undefined {
  if (!isDomainName(domain)) return `${domain || 'The root domain'} is not a domain name`;
  if (!isDomainName(ingressDomain)) return `${ingressDomain || 'The people\'s domain'} is not a domain name`;
  const registered = (value: string) => value.split('.').slice(-2).join('.');
  if (registered(domain) === registered(ingressDomain)) return 'People\'s instances and apps must be under a different registered domain from root\'s, or a page someone deploys would count as root\'s own site.';
  return undefined;
}

export type ServerBackupsState = 'making' | 'waiting' | 'on' | 'refused';

export interface ServerBackups {
  state: ServerBackupsState;
  said: string;
  at: string;
  repository?: string | undefined;
  firstSnapshot?: string | undefined;
}

export const ROOT_REPO_DIR = '/opt/nowrinkles';
export const ROOT_BACKUP_ENV = '/etc/koala/backup.env';

export function backupInstallScript(settings: BackupSettings, repoDir: string = ROOT_REPO_DIR): string {
  const lines = BACKUP_SETTINGS.map((name) => {
    const value = settings[name];
    if (!value || /[\r\n]/.test(value)) throw new Error(`${name} is not one line of text`);
    return `${name}=${value}`;
  });
  return [
    'set -euo pipefail',
    `install -d -m 700 ${shellQuote(ROOT_BACKUP_ENV.replace(/\/[^/]+$/, ''))}`,
    'umask 077',
    `cat > ${shellQuote(`${ROOT_BACKUP_ENV}.next`)} <<'KOALA_BACKUP_ENV'`,
    ...lines,
    'KOALA_BACKUP_ENV',
    `chmod 600 ${shellQuote(`${ROOT_BACKUP_ENV}.next`)}`,
    `mv -f ${shellQuote(`${ROOT_BACKUP_ENV}.next`)} ${shellQuote(ROOT_BACKUP_ENV)}`,
    `REPO_DIR=${shellQuote(repoDir)} bash ${shellQuote(`${repoDir}/scripts/root-node/units.sh`)}`,
    `bash ${shellQuote(`${repoDir}/scripts/root-node/backup.sh`)}`,
  ].join('\n');
}

export function firstSnapshotOf(lines: readonly string[]): string | undefined {
  for (const line of lines) {
    const found = /backed up to \S+: snapshot (\S+ at \S+)/.exec(line)?.[1];
    if (found) return found;
  }
  return undefined;
}

export const RECOVERY_KIT_FORMAT = 'koala-recovery-kit';
export const RECOVERY_KIT_VERSION = 1;

export interface RecoveryKit {
  format: typeof RECOVERY_KIT_FORMAT;
  version: typeof RECOVERY_KIT_VERSION;
  domain: string;
  release: string;
  madeAt: string;
  settings: Record<string, string>;
  backup?: BackupSettings | undefined;
}

export function envValuesOf(text: string, names: readonly string[]): { values: Record<string, string> } | { missing: string[] } {
  const values: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const found = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (found && names.includes(found[1]!) && found[2]!.trim()) values[found[1]!] = found[2]!.trim();
  }
  const missing = names.filter((name) => !(name in values));
  return missing.length ? { missing } : { values: Object.fromEntries(names.map((name) => [name, values[name]!])) };
}

export const ROOT_BACKEND_ENV = `${ROOT_REPO_DIR}/apps/backend/.env`;

export const irreplaceableReadCommand = (names: readonly string[]): string => `grep -E '^(${names.join('|')})=' ${shellQuote(ROOT_BACKEND_ENV)}`;

export const recoveryKitFileName =(domain: string, madeAt: string): string => `koala-recovery-kit-${domain}-${madeAt.slice(0, 10)}.json`;

export const orderStartOf = (order: Pick<ServerOrder, 'takeOver'>): OrderStart => (order.takeOver ? 'take-over' : 'buy');

const authorizedKeyLine = (publicKey: string): string => {
  const line = publicKey.trim();
  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+ [A-Za-z0-9._-]+$/.test(line)) throw new Error('the order\'s public key is not one ed25519 key line');
  return line;
};

export function keyInstallCommand(publicKey: string): string {
  const line = shellQuote(authorizedKeyLine(publicKey));
  return `install -d -m 700 /root/.ssh && touch /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys && { grep -qxF ${line} /root/.ssh/authorized_keys || echo ${line} >> /root/.ssh/authorized_keys; } && { ! command -v restorecon >/dev/null || restorecon -R /root/.ssh; }`;
}

export const TAKE_OVER_MARK = 'KOALA-TAKE-OVER';

export const takeOverCheckScript = [
  `echo "${TAKE_OVER_MARK} uid $(id -u)"`,
  `. /etc/os-release && echo "${TAKE_OVER_MARK} os $ID $VERSION_ID $PRETTY_NAME"`,
  `ip -o -4 addr show | awk '{print "${TAKE_OVER_MARK} address " $4}'`,
  `echo "${TAKE_OVER_MARK} hostkey $(cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)"`,
].join('\n');

export type TakeOverCheck = { hostKey: string } | { problem: string };

const ranItAgain = 'then press "I ran it" again';

export function takeOverCheckOf(lines: readonly string[], code: number, address: string): TakeOverCheck {
  const marked = (kind: string): string[] => lines.flatMap((line) => {
    const found = new RegExp(`^${TAKE_OVER_MARK} ${kind} (.*)$`).exec(line.trim());
    return found ? [found[1]!.trim()] : [];
  });
  const uid = marked('uid')[0];
  if (uid === undefined) {
    const said = lines.map((line) => line.trim()).filter(Boolean).at(-1);
    return { problem: `Koala could not sign in to ${address} as root with its key${said ? ` (ssh said: ${said})` : ` (ssh ended with ${code})`}. Run the command below on the server as root, make sure its SSH server lets root sign in with a key and answers on port 22 from the internet, ${ranItAgain}.` };
  }
  if (uid !== '0') return { problem: `Koala signed in to ${address} but not as root (user id ${uid}). Run the command as root (sudo -i first), ${ranItAgain}.` };
  const [id = '', version = '', ...pretty] = (marked('os')[0] ?? '').split(' ');
  if (id !== 'almalinux' || !/^10(\.|$)/.test(version)) {
    return { problem: `${address} runs ${pretty.join(' ') || 'an operating system Koala could not read'}, and root runs on ${ROOT_OS}. Koala wipes nothing: reinstall the server with ${ROOT_OS} yourself (your provider's control panel offers it), run the command again, ${ranItAgain}.` };
  }
  const addresses = marked('address').map((cidr) => cidr.split('/')[0]!);
  if (!addresses.includes(address)) {
    return { problem: `Koala reached a server at ${address}, but that server does not hold ${address} itself (its addresses: ${addresses.join(', ') || 'none'}). Koala takes over only the server whose public address is its own; name that server's own address, or one whose provider puts the public address on it.` };
  }
  const hostKey = marked('hostkey')[0];
  if (!hostKey || !/^ssh-ed25519 [A-Za-z0-9+/=]+$/.test(hostKey)) return { problem: `${address} has no ed25519 host key in /etc/ssh/ssh_host_ed25519_key.pub; run ssh-keygen -A on it as root, ${ranItAgain}.` };
  return { hostKey };
}

export const takeOverStoppedSaid = (address: string, publicKey: string | undefined): string =>
  `Koala's key stays in /root/.ssh/authorized_keys on ${address}${publicKey ? ` (the line ending ${publicKey.trim().split(' ').at(-1)})` : ''}; delete that line to take it out.`;
