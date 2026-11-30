import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const script = readFileSync(new URL('../../scripts/root-node/harden-host.sh', import.meta.url), 'utf8');

describe('harden-host.sh keeping the journal on disk', () => {
  it('makes the journal folder journald writes to, with its SELinux label, and moves what journald holds in memory into it once it restarts', () => {
    const made = script.indexOf('install -d -m 2755 -g systemd-journal /var/log/journal && restorecon -R /var/log/journal');
    const restarted = script.indexOf('systemctl restart systemd-journald');
    const flushed = script.indexOf('journalctl --flush');
    expect(made).toBeGreaterThan(0);
    expect(restarted).toBeGreaterThan(made);
    expect(flushed).toBeGreaterThan(restarted);
  });
});
