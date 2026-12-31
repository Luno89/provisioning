import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PORT_EVIDENCE_FILE, againCommand, heldCommand, keepPortEvidence, rootPublicPorts, scanned } from './port-evidence.js';

const EVIDENCE = 'KOALA_EVIDENCE_DIR';

describe('the ports root opens to anyone', () => {
  it('are the ones root\'s own scripts name, so the rehearsal and root\'s watch expect the same', () => {
    expect(rootPublicPorts()).toEqual([22, 443]);
  });
});

describe('what a port scan says', () => {
  it('reads each port as answered, with the address it was reached from and how long it took, or closed with why', () => {
    expect(scanned('22 answered 10.77.0.2:40112 0.004\n80 closed EHOSTUNREACH 1.020\n10258 answered 10.77.0.2:51234 63.418\n6443 closed ETIMEDOUT 130.112\n')).toEqual([
      { port: 22, answered: true, said: '10.77.0.2:40112', after: 0.004 },
      { port: 80, answered: false, said: 'EHOSTUNREACH', after: 1.02 },
      { port: 10258, answered: true, said: '10.77.0.2:51234', after: 63.418 },
      { port: 6443, answered: false, said: 'ETIMEDOUT', after: 130.112 },
    ]);
  });

  it('refuses a line that is not a scan result, so a scanner that broke is never read as every port closed', () => {
    expect(() => scanned('Traceback (most recent call last):\n')).toThrow(/Traceback/);
  });
});

describe('what is kept when a port answers that should not', () => {
  const scan = scanned('22 answered 10.77.0.2:40112 0.004\n10258 answered 10.77.0.2:51234 63.418\n80 closed EHOSTUNREACH 1.020\n');

  it('asks root and the prober what holds each such port and whether it answers again, and keeps their answers in the run folder', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'port-evidence-'));
    const asked: string[] = [];
    const said = await keepPortEvidence({
      host: '10.77.0.1',
      scan,
      beyond: [10258],
      root: async (command) => { asked.push(`root: ${command}`); return 'LISTEN 0 4096 127.0.0.1:10258 users:(("k3s-server",pid=10498,fd=201))\n'; },
      prober: async (command) => { asked.push(`prober: ${command}`); return command === againCommand('10.77.0.1', [10258]) ? '10258 does not answer again: EHOSTUNREACH\n' : 'no listener\n'; },
    }, { [EVIDENCE]: folder });
    const file = join(folder, PORT_EVIDENCE_FILE);
    expect(said).toBe(`what held 10258 on each side, read after the scan, is in ${file}`);
    expect(asked.sort()).toEqual([`prober: ${againCommand('10.77.0.1', [10258])}`, `prober: ${heldCommand([10258])}`, `root: ${heldCommand([10258])}`, `root: ${heldCommand([10258])}`].sort());
    const kept = readFileSync(file, 'utf8');
    expect(kept).toContain('10258 answered 10.77.0.2:51234 after 63.418 s');
    expect(kept).toContain('80 closed EHOSTUNREACH after 1.02 s');
    expect(kept).toContain('k3s-server');
    expect(kept).toContain('10258 does not answer again: EHOSTUNREACH');
    expect(kept.indexOf('k3s-server')).toBeLessThan(kept.indexOf('does not answer again'));
  });

  it('reads what holds the ports before it connects again, since a second connection changes what the first one left, and root once more after', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'port-evidence-'));
    const order: string[] = [];
    const again = againCommand('10.77.0.1', [10258]);
    await keepPortEvidence({
      host: '10.77.0.1',
      scan,
      beyond: [10258],
      root: async () => { order.push('root held'); return ''; },
      prober: async (command) => { order.push(command === again ? 'again' : 'prober held'); return ''; },
    }, { [EVIDENCE]: folder });
    expect([...order.slice(0, 2).sort(), ...order.slice(2)]).toEqual(['prober held', 'root held', 'again', 'root held']);
  });

  it('hides a secret of this run from what it keeps', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'port-evidence-'));
    await keepPortEvidence({ host: '10.77.0.1', scan, beyond: [10258], root: async () => 'users:(("caddy --token hunter2-very-secret"))\n', prober: async () => '' }, { [EVIDENCE]: folder, LAB_TOKEN: 'hunter2-very-secret' });
    expect(readFileSync(join(folder, PORT_EVIDENCE_FILE), 'utf8')).not.toContain('hunter2-very-secret');
  });

  it('keeps what one side could not say beside what the other did', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'port-evidence-'));
    await keepPortEvidence({ host: '10.77.0.1', scan, beyond: [10258], root: async () => { throw new Error('ssh ended with 255'); }, prober: async () => 'prober answer\n' }, { [EVIDENCE]: folder });
    const kept = readFileSync(join(folder, PORT_EVIDENCE_FILE), 'utf8');
    expect(kept).toContain('could not be collected: ssh ended with 255');
    expect(kept).toContain('prober answer');
  });

  it('says so when the run has no folder to keep it in, and asks nothing', async () => {
    let asked = 0;
    const said = await keepPortEvidence({ host: '10.77.0.1', scan, beyond: [10258], root: async () => { asked += 1; return ''; }, prober: async () => { asked += 1; return ''; } }, {});
    expect(said).toBe(`what held 10258 was not kept: this run has no ${EVIDENCE}, which tests/lib/run-live.ts sets`);
    expect(asked).toBe(0);
  });
});

describe('what each side is asked', () => {
  it('names the process and address listening on each port, the connections on it, the tracked connections and the whole firewall, never waiting on a password', () => {
    const command = heldCommand([3001, 10258]);
    expect(command).toContain('sudo -n ss -Htlnp "( sport = :3001 )"');
    expect(command).toContain('sudo -n ss -Htlnp "( sport = :10258 )"');
    expect(command).toContain('sudo -n ss -Htnp "( sport = :10258 or dport = :10258 )"');
    expect(command).toContain("sudo -n grep -E 'port=(3001|10258) ' /proc/net/nf_conntrack");
    expect(command).toContain('sudo -n nft list ruleset');
    expect(command).not.toMatch(/sudo (?!-n )/);
  });
});
