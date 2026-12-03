import fs from 'fs/promises';
import path from 'path';
import { withScratch } from '@koala/engine-core/files';
import { nodeProcesses } from '@koala/engine-core/node-processes';
import { succeeded, type Processes } from '@koala/engine-core/processes';

export interface SshKeypair {
  privateKey: string;
  publicKey: string;
}

export const generateSshKeypair = (comment: string, processes: Processes = nodeProcesses): Promise<SshKeypair> => withScratch('sshkeygen', async (folder) => {
  const keyPath = path.join(folder, 'id_ed25519');
  await succeeded(processes, { command: 'ssh-keygen', args: ['-t', 'ed25519', '-N', '', '-f', keyPath, '-C', comment] });
  const [privateKey, publicKey] = await Promise.all([
    fs.readFile(keyPath, 'utf-8'),
    fs.readFile(`${keyPath}.pub`, 'utf-8'),
  ]);
  return { privateKey, publicKey };
});
