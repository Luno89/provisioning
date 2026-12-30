import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('runs the stand-in for sudo it put first on PATH', () => {
  const ran = spawnSync('sudo', ['systemctl', 'start', 'k3s'], { env: { PATH: `${join(import.meta.dirname, 'bin')}:${process.env.PATH ?? ''}` }, encoding: 'utf8' });
  expect(ran.stdout).toBe('the stand-in was asked: systemctl start k3s\n');
});
