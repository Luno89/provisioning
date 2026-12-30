import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redacted } from '../../apps/backend/src/infrastructure/lib/server-orders.js';
import { EVIDENCE_VARIABLE, secretsOf } from './failure-evidence.js';

export const PORT_EVIDENCE_FILE = 'answering-ports.txt';

const LISTENING_SH = new URL('../../scripts/root-node/listening.sh', import.meta.url);

export function rootPublicPorts(): number[] {
  const named = /^PUBLIC_PORTS="([\d ]+)"$/m.exec(readFileSync(LISTENING_SH, 'utf8'))?.[1];
  if (!named) throw new Error('scripts/root-node/listening.sh no longer names the ports root opens to anyone (PUBLIC_PORTS)');
  return named.split(' ').map(Number);
}

export interface Scanned { port: number; answered: boolean; said: string; after: number }

export type Ask = (command: string) => Promise<string>;

const SCANNER = [
  'import asyncio, errno, sys, time',
  'began = time.monotonic()',
  'async def probe(port):',
  '    try:',
  '        _, writer = await asyncio.open_connection(sys.argv[1], port)',
  '    except OSError as closed:',
  '        return f"{port} closed {errno.errorcode.get(closed.errno, closed.errno)} {time.monotonic() - began:.3f}"',
  '    local = writer.get_extra_info("sockname")',
  '    writer.close()',
  '    return f"{port} answered {local[0]}:{local[1]} {time.monotonic() - began:.3f}"',
  'async def scan():',
  '    print("\\n".join(await asyncio.gather(*(probe(int(port)) for port in sys.argv[2:]))))',
  'asyncio.run(scan())',
];

const AGAIN = [
  'import errno, socket, subprocess, sys',
  'def shown(title, command):',
  '    print(f"== {title}", flush=True)',
  '    print(subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True).stdout, end="", flush=True)',
  'for port in sys.argv[2:]:',
  '    try:',
  '        held = socket.create_connection((sys.argv[1], int(port)))',
  '    except OSError as closed:',
  '        print(f"{port} does not answer again: {errno.errorcode.get(closed.errno, closed.errno)}", flush=True)',
  '        continue',
  '    with held:',
  '        local, peer = held.getsockname(), held.getpeername()',
  '        print(f"{port} answers again from {local[0]}:{local[1]} to {peer[0]}:{peer[1]}", flush=True)',
  '        shown(f"{port}: this connection, while open", ["sudo", "-n", "ss", "-Htnpi", f"( dport = :{port} )"])',
  '        shown(f"{port}: this connection as tracked, while open", ["sudo", "-n", "grep", "-E", f"port={port} ", "/proc/net/nf_conntrack"])',
];

const python = (script: readonly string[], host: string, ports: readonly number[]): string =>
  `python3 -c "$(echo ${Buffer.from(script.join('\n')).toString('base64')} | base64 -d)" ${host} ${ports.join(' ')}`;

export const scanCommand = (host: string, ports: readonly number[]): string => python(SCANNER, host, ports);

export const againCommand = (host: string, ports: readonly number[]): string => python(AGAIN, host, ports);

const RESULT = /^(\d+) (answered|closed) (\S+) (\d+(?:\.\d+)?)$/;

export function scanned(output: string): Scanned[] {
  return output.split('\n').filter((line) => line.trim()).map((line) => {
    const found = RESULT.exec(line.trim());
    if (!found) throw new Error(`the port scan said something that is not a result: ${line}`);
    return { port: Number(found[1]), answered: found[2] === 'answered', said: found[3]!, after: Number(found[4]) };
  });
}

export const heldCommand = (ports: readonly number[]): string => [
  ...ports.flatMap((port) => [
    `echo "== listening on ${port}, with its process"`,
    `sudo -n ss -Htlnp "( sport = :${port} )" 2>&1`,
    `echo "== connections on ${port}"`,
    `sudo -n ss -Htnp "( sport = :${port} or dport = :${port} )" 2>&1`,
  ]),
  'echo "== every listener, with its process"',
  'sudo -n ss -Htlnp 2>&1',
  'echo "== addresses and routes"',
  'ip -o addr 2>&1',
  'ip route 2>&1',
  'echo "== tracked connections on these ports"',
  `sudo -n grep -E 'port=(${ports.join('|')}) ' /proc/net/nf_conntrack 2>&1`,
  'echo "== the firewall"',
  'sudo -n nft list ruleset 2>&1',
].join('; ');

export interface PortEvidence { host: string; scan: readonly Scanned[]; beyond: readonly number[]; root: Ask; prober: Ask }

const orSay = async (ask: Ask, command: string): Promise<string> => {
  try {
    return await ask(command);
  } catch (err) {
    return `could not be collected: ${err instanceof Error ? err.message : String(err)}\n`;
  }
};

export async function keepPortEvidence(evidence: PortEvidence, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const folder = env[EVIDENCE_VARIABLE];
  const ports = evidence.beyond.join(', ');
  if (!folder) return `what held ${ports} was not kept: this run has no ${EVIDENCE_VARIABLE}, which tests/lib/run-live.ts sets`;
  const held = heldCommand(evidence.beyond);
  const [rootBefore, proberBefore] = await Promise.all([orSay(evidence.root, held), orSay(evidence.prober, held)]);
  const again = await orSay(evidence.prober, againCommand(evidence.host, evidence.beyond));
  const rootAfter = await orSay(evidence.root, held);
  const text = [
    `the scan of ${evidence.host} from the prober`,
    ...evidence.scan.map((each) => `${each.port} ${each.answered ? 'answered' : 'closed'} ${each.said} after ${each.after} s`),
    '',
    '==== root, before the prober connected again',
    rootBefore,
    '==== the prober, before it connected again',
    proberBefore,
    '==== the prober connecting again',
    again,
    '==== root, after the prober connected again',
    rootAfter,
  ].join('\n');
  const secrets = secretsOf(env);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, PORT_EVIDENCE_FILE);
  writeFileSync(file, text.split('\n').map((line) => redacted(line, secrets)).join('\n'));
  return `what held ${ports} on each side, read after the scan, is in ${file}`;
}
