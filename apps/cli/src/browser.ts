import { spawn } from 'node:child_process';

const OPENERS: Partial<Record<NodeJS.Platform, readonly string[]>> = { darwin: ['open'], win32: ['cmd', '/c', 'start', ''] };

export function openInBrowser(url: string, opener: readonly string[] = OPENERS[process.platform] ?? ['xdg-open']): Promise<void> {
  const [program, ...args] = opener as [string, ...string[]];
  return new Promise((opened, refused) => {
    const child = spawn(program, [...args, program === 'cmd' ? url.replaceAll('&', '^&') : url], { stdio: 'ignore', detached: true });
    child.once('error', (err: NodeJS.ErrnoException) => refused(new Error(err.code === 'ENOENT' ? `${program} is not installed` : `${program} did not start: ${err.message}`)));
    child.once('exit', (code, signal) => (code === 0 ? opened() : refused(new Error(`${program} ended with ${signal ?? code}`))));
    child.unref();
  });
}
