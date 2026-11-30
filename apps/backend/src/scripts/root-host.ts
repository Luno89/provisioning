import { ignore } from '@koala/engine-core/failures';
import dotenv from 'dotenv';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  backendSettingsFrom, claimSettingsFrom, connectTemporalAs, createDatabase, getTemporalClient, keepPayloadsIn, nodeProcesses, operatorsAmong, type Processes,
} from '../platform/index.js';
import {
  CredentialService, generateSshKeypair, rootNodeFollower, rootSignInProviders, runScriptOverSsh, ServerOrderService, type ServerOrderView,
} from '../infrastructure/index.js';

export interface RootHostAsk {
  ip: string;
  sshUser: string;
  domain: string;
  ingressDomain: string;
  email: string;
  signIn: { id: string; values: Record<string, string> }[];
}

export interface RootHostDeps {
  orders: Pick<ServerOrderService, 'list' | 'get' | 'own' | 'begin' | 'setupCode' | 'sshKey'>;
  owner: string;
  processes?: Processes;
  ask: (prompt: string) => Promise<string>;
  keypair: () => Promise<{ publicKey: string; privateKey: string }>;
  follow: (orderId: string, heard: (order: ServerOrderView) => void) => Promise<ServerOrderView>;
  log: (line: string) => void;
}

const GONE = new Set(['stopped', 'quote-cancelled']);

export function newLines(before: readonly string[], now: readonly string[]): string[] {
  for (let kept = Math.min(before.length, now.length); kept > 0; kept -= 1) {
    if (now.slice(0, kept).every((line, at) => line === before[before.length - kept + at])) return now.slice(kept);
  }
  return [...now];
}
const FIELDS = ['ssh', 'domain', 'ingressDomain', 'email'] as const;

export function rootHostFile(text: string): RootHostAsk | { problem: string } {
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    return { problem: 'The file is not JSON; start from scripts/root-node/root-host.example.json.' };
  }
  const file = (read && typeof read === 'object' ? read : {}) as Record<string, unknown>;
  for (const field of FIELDS) {
    if (typeof file[field] !== 'string' || !(file[field] as string).trim()) return { problem: `The file has no "${field}".` };
  }
  const ssh = /^([^@\s]+)@([^@\s]+)$/.exec((file['ssh'] as string).trim());
  if (!ssh) return { problem: '"ssh" is user@address, the account you sign in to the server with, which can use sudo.' };
  const providers = rootSignInProviders(undefined);
  const signIn: RootHostAsk['signIn'] = [];
  const asked = (file['signIn'] ?? {}) as Record<string, unknown>;
  for (const [id, given] of Object.entries(asked)) {
    const provider = providers.find((candidate) => candidate.id === id);
    if (!provider) return { problem: `${id} is not a sign-in provider; Koala knows ${providers.map((candidate) => candidate.id).join(', ')}.` };
    const values: Record<string, string> = {};
    for (const [key, value] of Object.entries((given && typeof given === 'object' ? given : {}) as Record<string, unknown>)) {
      const field = provider.fields.find((candidate) => candidate.key === key);
      if (!field) return { problem: `${provider.label} has no field ${key}; it has ${provider.fields.map((candidate) => candidate.key).join(', ')}.` };
      if (field.secret) return { problem: `${provider.label}'s ${key} is asked for, never kept in the file.` };
      if (typeof value !== 'string') return { problem: `${provider.label}'s ${key} is not text.` };
      values[key] = value;
    }
    signIn.push({ id, values });
  }
  return {
    ip: ssh[2]!,
    sshUser: ssh[1]!,
    domain: (file['domain'] as string).trim().toLowerCase(),
    ingressDomain: (file['ingressDomain'] as string).trim().toLowerCase(),
    email: (file['email'] as string).trim(),
    signIn,
  };
}

const CHECK = [
  'sudo -n true 2>/dev/null || exit 10',
  '. /etc/os-release',
  'echo "os=$ID $VERSION_ID"',
].join('\n');

const PUBLIC_KEY = /^ssh-ed25519 [A-Za-z0-9+/=]+(?: [\w.@-]+)?$/;

const keyScript = (key: string): string => [
  'set -e',
  `KEY='${key}'`,
  'sudo install -d -m 700 /root/.ssh',
  'sudo touch /root/.ssh/authorized_keys',
  'sudo chmod 600 /root/.ssh/authorized_keys',
  'sudo grep -qxF "$KEY" /root/.ssh/authorized_keys || echo "$KEY" | sudo tee -a /root/.ssh/authorized_keys >/dev/null',
].join('\n');

export async function rootHost(text: string, deps: RootHostDeps): Promise<boolean> {
  const { log } = deps;
  const refuse = (why: string): false => { log(why); return false; };
  const file = rootHostFile(text);
  if ('problem' in file) return refuse(file.problem);
  const person = { host: file.ip, user: file.sshUser };
  const lines: string[] = [];
  const checked = await runScriptOverSsh(person, CHECK, (line) => lines.push(line), deps.processes ?? nodeProcesses);
  if (checked === 10) return refuse(`sudo asks ${file.sshUser} for a password on ${file.ip}; let ${file.sshUser} use sudo without one, or sign in as root.`);
  if (checked !== 0) return refuse(`${file.sshUser}@${file.ip} did not answer over SSH (${checked}): ${lines.join(' ').trim() || 'nothing said'}`);
  const said = (name: string) => lines.find((line) => line.startsWith(`${name}=`))?.slice(name.length + 1).trim() ?? '';
  const os = said('os');
  if (os !== 'ubuntu 24.04') return refuse(`${file.ip} runs ${os || 'an OS that does not say'}; root installs only on Ubuntu 24.04 for now.`);

  const known = (await deps.orders.list(deps.owner)).find((order) => order.provider === 'own' && order.ip === file.ip && order.domain === file.domain && !GONE.has(order.state));
  if (known?.state === 'ready') {
    log(`Root already runs at https://app.${file.domain} on ${file.ip} (order ${known.id}); there is nothing to do.`);
    return true;
  }
  let order = known;
  if (!order) {
    const providers = rootSignInProviders(file.domain);
    const signIn = [];
    for (const chosen of file.signIn) {
      const provider = providers.find((candidate) => candidate.id === chosen.id)!;
      const values = { ...chosen.values };
      for (const field of provider.fields.filter((candidate) => candidate.secret)) values[field.key] = await deps.ask(`${provider.label} ${field.label.toLowerCase()}: `);
      signIn.push({ id: chosen.id, values });
    }
    order = await deps.orders.own(deps.owner, { ip: file.ip, sshUser: file.sshUser, domain: file.domain, ingressDomain: file.ingressDomain, acmeEmail: file.email, signIn }, await deps.keypair());
  }
  const key = order.sshPublicKey ?? '';
  if (!PUBLIC_KEY.test(key)) return refuse(`The order's key is not an ed25519 public key: ${key}`);
  const keyed = await runScriptOverSsh(person, keyScript(key), (line) => log(line), deps.processes ?? nodeProcesses);
  if (keyed !== 0) return refuse(`Putting Koala's key on ${file.ip} ended with ${keyed}.`);
  const asRoot: string[] = [];
  const { privateKey } = await deps.orders.sshKey(deps.owner, order.id);
  const rooted = await runScriptOverSsh({ host: file.ip, privateKey }, 'true', (line) => asRoot.push(line), deps.processes ?? nodeProcesses);
  if (rooted !== 0) return refuse(`root on ${file.ip} does not take Koala's key (${rooted}): ${asRoot.join(' ').trim() || 'nothing said'}. Let root sign in with a key in sshd_config (PermitRootLogin prohibit-password, root not left out by AllowUsers or a Match block), then run this again.`);
  log(`Koala's key is on root@${file.ip}; following the install (order ${order.id}).`);

  let heardLog = (await deps.orders.get(deps.owner, order.id)).log ?? [];
  await deps.orders.begin(deps.owner, order.id);
  let codeShown = false;
  const heard = async (now: ServerOrderView) => {
    for (const line of newLines(heardLog, now.log ?? [])) log(line);
    heardLog = now.log ?? heardLog;
    if (now.state === 'ready' && now.hasSetupCode && !codeShown) {
      codeShown = true;
      log(`Setup code (shown once): ${await deps.orders.setupCode(deps.owner, now.id)}`);
    }
  };
  let pending = Promise.resolve();
  const ended = await deps.follow(order.id, (now) => { pending = pending.then(() => heard(now)); });
  await pending;
  await heard(ended);
  if (ended.state !== 'ready') return refuse(`Root is not running: ${ended.said}. Fix it and run this again; it carries on the same order.`);
  return true;
}

function hidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    if (!input.isTTY) {
      reject(new Error(`${prompt.trim()} is asked on a terminal, and this has none`));
      return;
    }
    process.stdout.write(prompt);
    let typed = '';
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const done = (answer: () => void) => {
      input.setRawMode(false);
      input.pause();
      input.off('data', heard);
      process.stdout.write('\n');
      answer();
    };
    const heard = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return done(() => resolve(typed));
        if (char === '\u0003') return done(() => reject(new Error('stopped')));
        if (char === '\u007f') typed = typed.slice(0, -1);
        else typed += char;
      }
    };
    input.on('data', heard);
  });
}

async function main(): Promise<void> {
  const [path] = process.argv.slice(2);
  if (!path) throw new Error('usage: npm run root:host -- <file>   (copy scripts/root-node/root-host.example.json to root-host.json and fill it in)');
  const text = await readFile(resolve(process.env['INIT_CWD'] ?? process.cwd(), path), 'utf8');
  const devRoot = fileURLToPath(new URL('../../data/dev/root.env', import.meta.url));
  await access(devRoot).catch(() => { throw new Error('your dev Koala has no settings yet; start it with npm run dev, then run this again'); });
  dotenv.config({ path: devRoot, quiet: true });
  dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });
  const settings = backendSettingsFrom(process.env);
  connectTemporalAs(settings);
  keepPayloadsIn(settings.mongo);
  const db = createDatabase({ mongo: settings.mongo, dataKey: settings.keys.data });
  await db.init();
  try {
    const claims = claimSettingsFrom(settings.role);
    const owner = operatorsAmong(await db.accounts.getUsers(), claims)[0]?.id;
    if (!owner) throw new Error('this Koala has no operator yet; sign up at it first');
    const credentials = new CredentialService(db, settings.keys.data, { claims, credentials: settings.operator });
    const orders = new ServerOrderService({ store: db.infrastructure, dataKey: settings.keys.data, credentials, ...rootNodeFollower() });
    const ok = await rootHost(text, {
      orders,
      owner,
      ask: hidden,
      keypair: () => generateSshKeypair('koala-root'),
      log: (line) => console.log(line),
      follow: async (id, heard) => {
        const watching = db.infrastructure.watchServerOrder(id, () => { orders.get(owner, id).then(heard, ignore('the record is read once more when the workflow ends')); });
        await watching.ready;
        heard(await orders.get(owner, id));
        const { workflowId } = await orders.get(owner, id);
        if (!workflowId) throw new Error('the order was not followed');
        await (await getTemporalClient()).workflow.getHandle(workflowId).result();
        await watching.close();
        return orders.get(owner, id);
      },
    });
    if (!ok) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then(() => process.exit(), (error: Error) => {
    console.error(`root:host — ${error.message}`);
    process.exit(1);
  });
}
