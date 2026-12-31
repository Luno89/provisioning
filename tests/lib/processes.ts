import { spawnedProcesses, withEnvironment } from '@koala/engine-core/node-processes';

export const here = spawnedProcesses(withEnvironment(process.env));

export async function said(command: string, ...args: string[]): Promise<string> {
  const run = await here.run({ command, args });
  if (run.code !== 0) throw new Error(`${command} ${args.slice(0, 4).join(' ')} failed (exit ${run.code}): ${run.stderr.trim()}`);
  return run.stdout.trim();
}

export const dockerSaid = (...args: string[]): Promise<string> => said('docker', ...args);
