import type { VmState } from './disposable-vm.js';
import { UPGRADE_WORDS } from '../../apps/backend/src/instances/lib/self-upgrade.js';

export const UPDATE_COPIES = ['update.sh', 'cdktf-bindings.sh', 'verify-release.sh', 'lab.sh', 'root-tls.sh', 'root-ready.sh', 'ready-verdict.ts', 'listening.sh', 'headscale-key.sh'] as const;

export const imageTagOf = (commit: string): string => commit.slice(0, 12);

export const labHostsLine = (domain: string, address: string): string => `${address} app.${domain} mesh.${domain}`;

export const labDnsmasq = (domain: string, address: string): string =>
  ['bind-dynamic', `listen-address=${address},127.0.0.1`, `address=/${domain}/${address}`, ''].join('\n');

export const temporalCli = (server: string, adminTools: string): string =>
  `docker run --rm --network "container:${server}" --entrypoint temporal "${adminTools}"`;

export const LAB_CA ='/etc/pki/ca-trust/source/anchors/koala-lab.crt';

export const labFirewall = (lan: string, apiPort: number): string[] =>
  [['53', 'udp'], ['53', 'tcp'], [String(apiPort), 'tcp']].map(([port, protocol]) => `rule family="ipv4" source address="${lan}" port port="${port}" protocol="${protocol}" accept`);

const field = (line: string, name: string): string | undefined => new RegExp(`(?:^|\\s)${name}=("?)([^"\\s]+)\\1`).exec(line)?.[2];

export const auditLogged = (types: string): string => `sudo ausearch --input-logs -m ${types} -ts boot`;

export const SELINUX_DENIALS = auditLogged('AVC,USER_AVC,SELINUX_ERR');

export function selinuxDenials(ausearch: string): string[] {
  return ausearch.split('\n').filter((line) => /avc:\s+denied/.test(line)).map((line) => {
    const permissions = /denied\s+\{\s*([^}]+?)\s*\}/.exec(line)?.[1] ?? '';
    const comm = field(line, 'comm');
    const name = field(line, 'name');
    const tclass = field(line, 'tclass') ?? '';
    const tcontext = field(line, 'tcontext') ?? '';
    const what = name ? `${name} (${tcontext}, ${tclass})` : `${tclass} (${tcontext})`;
    return `${comm ? `${comm} ` : ''}denied ${permissions} on ${what} from ${field(line, 'scontext') ?? ''}`;
  });
}

export interface Report { status: string; detail?: string | undefined }

const PLATFORM_LOG = /\/app\/apps\/backend\/data\/logs\/platform-[\w.-]*?\.log/g;

export const platformLogsNamed = (failure: string): string[] => [...new Set(failure.match(PLATFORM_LOG) ?? [])];

export function noted(trail: Report[], next: Report): Report[] {
  const last = trail[trail.length - 1];
  if (last && last.status === next.status && last.detail === next.detail) return trail;
  return [...trail, { status: next.status, detail: next.detail }];
}

export interface Expected { status: string; detail: string; why?: true }

export function upgradedToReady(trail: Report[], from: string, to: string): boolean {
  const asked = trail.findIndex((report) => report.status === 'installing' && report.detail === UPGRADE_WORDS.upgrading(from, to));
  if (asked < 0) return false;
  const after = trail.slice(asked + 1);
  if (after.length === 0) return false;
  const final = after[after.length - 1]!;
  if (final.status !== 'ready' || !after.slice(0, -1).every((report) => report.status === 'installing')) return false;
  const onTarget = (detail: string | undefined): boolean => detail === UPGRADE_WORDS.upgraded(to) || detail === UPGRADE_WORDS.running(to);
  if (onTarget(final.detail)) return true;
  return final.detail === 'Ready' && after.slice(0, -1).some((report) => onTarget(report.detail));
}

export const failedUpgradeReports = (from: string, to: string): Expected[] => [
  { status: 'installing', detail: UPGRADE_WORDS.upgrading(from, to) },
  { status: 'failed', detail: UPGRADE_WORDS.rolledBack(to, from), why: true },
];

export function endsWith(trail: Report[], wanted: Expected[]): boolean {
  if (wanted.length > trail.length) return false;
  const tail = trail.slice(trail.length - wanted.length);
  return wanted.every((report, index) => tail[index]?.status === report.status
    && (report.why ? (tail[index]?.detail ?? '').startsWith(`${report.detail}: `) : tail[index]?.detail === report.detail));
}

export const unsignedRefusal = (tag: string, signers: string): string => `Refusing ${tag}: root moves only onto a release signed by a key in ${signers}`;

export const inFlightRefusal = (running: number): string =>
  `${running} workflow(s) are running. Wait, or re-run with --force (costs them one retry attempt).`;

export function revisionRunning(history: Array<{ revision: number; values: { image?: { tag?: string } } }>, tag: string): number | undefined {
  return [...history].reverse().find((entry) => entry.values.image?.tag === tag)?.revision;
}

export interface UnhostableRelease { tag: string; why: string }

export const UNHOSTABLE_RELEASES: readonly UnhostableRelease[] = [
  { tag: 'v2026.10.23', why: 'its Temporal health check dials the Docker gateway, which a hardened root no longer publishes on' },
  { tag: 'v2026.11.25-2', why: 'its root scripts install on Ubuntu, and root runs on AlmaLinux 10 from its first install' },
];

export const unhostable = (tag: string): UnhostableRelease | undefined => UNHOSTABLE_RELEASES.find((release) => release.tag === tag);

export const STAND_IN_REF = 'v2099.12.29';

export const CARRIED_FIELDS = ['stamp', 'password', 'work', 'previous', 'previousTag', 'root', 'instance', 'rootCookie', 'cookie', 'instanceId', 'projectId', 'repoFile', 'deploymentId', 'registry'] as const;

export type Carried = Record<Exclude<(typeof CARRIED_FIELDS)[number], 'root' | 'instance'>, string> & { root: VmState; instance: VmState };

export function carriedFrom(text: string): Carried {
  let read: Record<string, unknown>;
  try {
    read = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`${text.slice(0, 60)} is not what a kept rehearsal writes`);
  }
  for (const field of CARRIED_FIELDS) {
    if (read[field] === undefined || read[field] === '') throw new Error(`the kept rehearsal carries no ${field}, so its candidate steps cannot resume: run it again with --keep from the start`);
  }
  return read as unknown as Carried;
}

const quotedForShell = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

export const LAB_DOMAIN = 'koala.internal';
export const ROOT_LAN = '10.77.0.1';
export const LAB_LAN = '10.77.0.0/24';
export const ROOT_API_PORT = 3001;
export const ROOT_URL = `http://app.${LAB_DOMAIN}:${ROOT_API_PORT}`;
export const ROOT_REPO = '/opt/nowrinkles';
export const ROOT_ORIGIN = '/opt/nowrinkles-origin.git';

const COMPOSE_ENV = `${ROOT_REPO}/.env`;

function composeEnvLine(name: string, value: string): string {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new Error(`${JSON.stringify(name)} is not a compose setting's name`);
  if (!/^[^\s'"#$]+$/.test(value)) throw new Error(`${name}=${JSON.stringify(value)} cannot be written into root's compose .env as typed`);
  return `printf '%s\\n' ${quotedForShell(`${name}=${value}`)} >> ${COMPOSE_ENV}`;
}

const BACKEND_DROP_IN = '/etc/systemd/system/nowrinkles.service.d';

function backendUnitLines(settings: Record<string, string>): string[] {
  const lines = Object.entries(settings).map(([name, value]) => {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new Error(`${JSON.stringify(name)} is not a setting's name`);
    if (!/^[^\s'"#$%\\]+$/.test(value)) throw new Error(`${name}=${JSON.stringify(value)} cannot be given to root's backend unit as typed`);
    return quotedForShell(`Environment=${name}=${value}`);
  });
  return lines.length ? [`install -d -m 755 ${BACKEND_DROP_IN}`, `printf '%s\\n' '[Service]' ${lines.join(' ')} > ${BACKEND_DROP_IN}/suite.conf`] : [];
}

export const bootstrapScript = (k3sUrl: string, env: Record<string, string> = {}, composeEnv: Record<string, string> = {}, backendEnv: Record<string, string> = {}): string => [
  'set -euo pipefail',
  `export K3S_MIRROR=${k3sUrl} CERTIFICATES=internal DOMAIN=${LAB_DOMAIN} PUBLIC_URL=${ROOT_URL}`,
  ...Object.entries(env).map(([name, value]) => `export ${name}=${quotedForShell(value)}`),
  ...(Object.keys(composeEnv).length ? [`[ -f ${COMPOSE_ENV} ] || install -m 600 /dev/null ${COMPOSE_ENV}`, ...Object.entries(composeEnv).map(([name, value]) => composeEnvLine(name, value))] : []),
  ...backendUnitLines(backendEnv),
  `bash ${ROOT_REPO}/scripts/root-node/bootstrap.sh > /tmp/bootstrap.log 2>&1 || { tail -60 /tmp/bootstrap.log; exit 1; }`,
].join('\n');

export interface RehearsedRoot { commit: string; at: string }

export function rehearsedRootFrom(text: string | undefined): RehearsedRoot | undefined {
  if (text === undefined) return undefined;
  const record = JSON.parse(text) as Partial<RehearsedRoot>;
  if (!record.commit) throw new Error('the rehearsal\'s record of its last passed candidate names no commit');
  return { commit: record.commit, at: record.at ?? '' };
}

export function standIn(named: string | undefined, recorded: RehearsedRoot | undefined): { commit: string; why: string } {
  if (named) return { commit: named, why: 'named by RELEASE_LIVE_STAND_IN' };
  if (recorded) return { commit: recorded.commit, why: `the last candidate the rehearsal passed, on ${recorded.at}` };
  throw new Error('no candidate has passed the rehearsal yet, so no root is known to run: name one with RELEASE_LIVE_STAND_IN=<commit>');
}

export function setupCodeFrom(printed: string): string {
  const lines = printed.split('\n');
  const at = lines.findIndex((line) => line.includes('with this setup code in the invite field:'));
  const code = at < 0 ? undefined : lines[at + 1]?.trim();
  if (!code || !/^[0-9a-f]{32}$/.test(code)) throw new Error('bootstrap.sh printed no setup code for the first account');
  return code;
}
