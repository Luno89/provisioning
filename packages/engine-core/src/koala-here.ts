import os from 'node:os';
import path from 'node:path';

export interface KoalaHeld {
  instanceId: string;
  installId?: string | undefined;
  readyAt?: string | undefined;
}

export function koalaHeldOf(text: string): KoalaHeld | undefined {
  const [instanceId, installId, readyAt] = text.trim().split(/\s+/);
  return instanceId ? { instanceId, ...(installId ? { installId } : {}), ...(installId && readyAt ? { readyAt } : {}) } : undefined;
}

export const koalaHereText = (held: KoalaHeld): string =>
  `${[held.instanceId, ...(held.installId ? [held.installId, ...(held.readyAt ? [held.readyAt] : [])] : [])].join(' ')}\n`;

export const koalaHereFile = (env: NodeJS.ProcessEnv = process.env): string => path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'koala', 'koala-here');
