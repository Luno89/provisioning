import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';

export default async function setup(): Promise<void> {
  const started = process.env.FIXTURE_STARTED_IN;
  if (!started) return;
  const left = spawn('sleep', ['600'], { stdio: 'ignore' });
  appendFileSync(started, `${process.pid}\n${left.pid}\n`);
  await new Promise(() => undefined);
}
