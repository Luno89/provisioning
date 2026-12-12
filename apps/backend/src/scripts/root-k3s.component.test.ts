import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('./root-k3s.ts', import.meta.url));

const programs = (written: Record<string, string>): string => {
  const bin = mkdtempSync(join(tmpdir(), 'koala-root-k3s-bin-'));
  for (const [name, body] of Object.entries(written)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
};

describe('root-k3s.ts, as root\'s bootstrap and update run it', () => {
  it('exits non-zero when root\'s k3s cannot be started, so the bootstrap stops, its output saying the step that failed', () => {
    const bin = programs({
      systemctl: 'case "$1" in is-active) echo inactive; exit 3 ;; *) echo inactive ;; esac',
      bash: 'echo "k3s is not installed on this server" >&2; exit 1',
    });

    const ran = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), SCRIPT], { env: { ...process.env, PATH: bin }, encoding: 'utf8' });

    expect(ran.status, ran.stderr).toBe(1);
    expect(ran.stdout).toMatch(/\[1\] .*k3s/i);
    expect(ran.stdout).toContain('failed:');
  });
});
