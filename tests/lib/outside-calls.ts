import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { BlockList } from 'node:net';
import { basename } from 'node:path';
import { RUN_PARENT_VARIABLE } from '@koala/environments';
import { readTree } from './process-tree.js';

export interface OpenSocket { ip: string; port: number; uid: number; inode: string; local: string }
export interface OutsideCall { ip: string; port: number; pid: number; command: string; test?: string | undefined }
export interface AllowedCall { test: string; program: string; host: string; why: string }
export interface OutsideVerdict { allowed: string[]; refused: string[] }

const LISTENS = '0A';
const NO_INODE = '0';
const TABLES = ['/proc/net/tcp', '/proc/net/tcp6'];
const LOOK_EVERY_MS = 25;
const LONGEST_COMMAND = 160;

const INSIDE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) INSIDE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32]] as const) INSIDE.addSubnet(net, bits, 'ipv6');

export const isOutside = (ip: string): boolean => !INSIDE.check(ip, ip.includes(':') ? 'ipv6' : 'ipv4');

export function addressOf(hex: string): string {
  if (!/^([0-9A-F]{8}|[0-9A-F]{32})$/.test(hex)) throw new Error(`${hex} is no address of /proc/net/tcp`);
  const bytes = (hex.match(/.{8}/g) ?? []).flatMap((word) => (word.match(/../g) ?? []).reverse().map((byte) => parseInt(byte, 16)));
  if (bytes.length === 4) return bytes.join('.');
  if (bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 255 && bytes[11] === 255) return bytes.slice(12).join('.');
  return Array.from({ length: 8 }, (_, at) => (bytes[at * 2]! * 256 + bytes[at * 2 + 1]!).toString(16)).join(':');
}

export function socketsIn(table: string): OpenSocket[] {
  return table.split('\n').slice(1).flatMap((line) => {
    const [, local = '', remote = '', state = '', , , , uid = '', , inode = NO_INODE] = line.trim().split(/\s+/);
    if (state === '' || state === LISTENS || inode === NO_INODE) return [];
    const [address = '', port = ''] = remote.split(':');
    return [{ ip: addressOf(address), port: parseInt(port, 16), uid: Number(uid), inode, local }];
  });
}

const missing = (err: unknown): boolean => ['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes((err as NodeJS.ErrnoException).code ?? '');

function readOr<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch (err) {
    if (missing(err)) return otherwise;
    throw err;
  }
}

const parentOf = (pid: number): number => {
  const stat = readOr(() => readFileSync(`/proc/${pid}/stat`, 'utf8'), '');
  return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1] ?? 0);
};

function lineage(pid: number): number[] {
  const line: number[] = [];
  for (let at = pid; at > 1 && !line.includes(at); at = parentOf(at)) line.push(at);
  return line;
}

const holds = (pid: number, inode: string): boolean =>
  readOr(() => readdirSync(`/proc/${pid}/fd`), []).some((fd) => readOr(() => readlinkSync(`/proc/${pid}/fd/${fd}`), '') === `socket:[${inode}]`);

const commandOf = (pid: number): string => readOr(() => readFileSync(`/proc/${pid}/cmdline`, 'utf8'), '').split('\0').filter(Boolean).join(' ').slice(0, LONGEST_COMMAND);

const runParentOf = (pid: number): string | undefined =>
  readOr(() => readFileSync(`/proc/${pid}/environ`, 'utf8'), '').split('\0').find((one) => one.startsWith(`${RUN_PARENT_VARIABLE}=`))?.slice(RUN_PARENT_VARIABLE.length + 1);

export interface OutsideWatchOptions {
  roots: () => readonly number[];
  parent?: string | undefined;
  workers: () => ReadonlyMap<number, string>;
  outside?: (ip: string, port: number) => boolean;
  seen?: (call: OutsideCall) => void;
}

export interface OutsideWatch { calls(): readonly OutsideCall[]; stop(): void }

export function watchOutside({ roots, parent, workers, outside = isOutside, seen }: OutsideWatchOptions): OutsideWatch {
  const calls: OutsideCall[] = [];
  const looked = new Set<string>();
  const own = process.getuid?.();
  const look = (): void => {
    const found = TABLES.flatMap((table) => socketsIn(readFileSync(table, 'utf8'))).filter((one) => one.uid === own && !looked.has(one.inode) && outside(one.ip, one.port));
    if (found.length === 0) return;
    const under = readTree(roots()).processes.map((one) => one.pid).reverse();
    const strays = (): number[] => (parent === undefined ? [] : readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number).filter((pid) => runParentOf(pid) === parent));
    for (const { ip, port, inode } of found) {
      looked.add(inode);
      const pid = under.find((one) => holds(one, inode)) ?? strays().find((one) => holds(one, inode));
      if (pid === undefined) continue;
      const line = lineage(pid);
      const files = workers();
      const worker = line.find((one) => files.has(one));
      const call = { ip, port, pid, command: commandOf(pid), test: worker === undefined ? undefined : files.get(worker) };
      calls.push(call);
      seen?.(call);
    }
  };
  look();
  const timer = setInterval(look, LOOK_EVERY_MS);
  return { calls: () => calls, stop: () => { clearInterval(timer); } };
}

const reached = (call: OutsideCall): string => `${call.command} reached ${call.ip}:${call.port}`;

export const callSaid = (call: OutsideCall, who: string = call.test ?? 'the setup'): string => `${who}: ${reached(call)}`;

const programOf = (command: string): string => basename(command.split(' ')[0] ?? '');

export function verdictOn(layer: string, calls: readonly OutsideCall[], list: readonly AllowedCall[]): OutsideVerdict {
  const allowed = new Set<string>();
  const refused = new Map<string, number>();
  for (const call of calls) {
    const said = callSaid(call, call.test ?? `the ${layer} layer's setup`);
    const entry = list.find((one) => one.test === call.test && one.program === programOf(call.command));
    if (entry) allowed.add(`${said}, allowed for ${entry.host}: ${entry.why}`);
    else refused.set(said, (refused.get(said) ?? 0) + 1);
  }
  return { allowed: [...allowed], refused: [...refused].map(([said, times]) => (times === 1 ? said : `${said}, ${times} times`)) };
}
