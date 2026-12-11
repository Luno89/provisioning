import { join } from 'node:path';
import { withScratch, writePrivate } from '@koala/engine-core/files';
import { nodeProcesses, type Processes } from '../../platform/index.js';

export interface SshTarget {
  host: string;
  privateKey: string;
  user?: string;
  port?: number;
  hostKey?: string | undefined;
}

interface SshFiles { keyPath: string; knownHosts?: string | undefined }

const withKey = <T>(target: SshTarget, work: (files: SshFiles) => Promise<T>): Promise<T> => withScratch('koala-ssh', async (folder) => {
  const keyPath = join(folder, 'id_ed25519');
  await writePrivate(keyPath, target.privateKey.endsWith('\n') ? target.privateKey : `${target.privateKey}\n`);
  if (!target.hostKey) return work({ keyPath });
  const knownHosts = join(folder, 'known_hosts');
  const named = target.port && target.port !== 22 ? `[${target.host}]:${target.port}` : target.host;
  await writePrivate(knownHosts, `${named} ${target.hostKey.trim()}\n`);
  return work({ keyPath, knownHosts });
});

const sshArgs = (target: SshTarget, files: SshFiles): string[] => [
  '-i', files.keyPath,
  '-p', String(target.port ?? 22),
  '-o', `StrictHostKeyChecking=${files.knownHosts ? 'yes' : 'no'}`,
  '-o', `UserKnownHostsFile=${files.knownHosts ?? '/dev/null'}`,
  '-o', 'BatchMode=yes',
  '-o', 'ConnectTimeout=15',
  '-o', 'ServerAliveInterval=30',
  `${target.user ?? 'root'}@${target.host}`,
];

export function runScriptOverSsh(target: SshTarget, script: string, onLine: (line: string) => void, processes: Processes = nodeProcesses): Promise<number> {
  return withKey(target, async (files) => {
    const lines = (): { push(chunk: string): void; end(): void } => {
      let pending = '';
      return {
        push(chunk) {
          pending += chunk;
          const complete = pending.split('\n');
          pending = complete.pop() ?? '';
          for (const line of complete) onLine(line.replace(/\r$/, ''));
        },
        end() {
          if (pending) onLine(pending);
          pending = '';
        },
      };
    };
    const out = lines();
    const err = lines();
    const ran = await processes.run({ command: 'ssh', args: [...sshArgs(target, files), 'bash -s'], input: script }, { stdout: (chunk) => out.push(chunk), stderr: (chunk) => err.push(chunk) });
    out.end();
    err.end();
    return ran.signal !== undefined ? 1 : ran.code;
  });
}

export async function sshAnswers(target: SshTarget, processes: Processes = nodeProcesses): Promise<boolean> {
  return (await runScriptOverSsh(target, 'true', () => undefined, processes)) === 0;
}

export async function readOverSsh(target: SshTarget, command: string, processes: Processes = nodeProcesses): Promise<string> {
  const lines: string[] = [];
  const code = await runScriptOverSsh(target, command, (line) => lines.push(line), processes);
  if (code !== 0) throw new Error(`${command.split(' ')[0]} on ${target.host} ended with ${code}`);
  return lines.join('\n');
}
