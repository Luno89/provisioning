import { describe, expect, it } from 'vitest';
import { isOutside } from './outside-address.js';
import { addressOf, callSaid, socketsIn, verdictOn, type OutsideCall } from './outside-calls.js';

const TABLE = [
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
  '   0: 0100007F:0BBA 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 11111 1 0000000000000000 100 0 0 10 0',
  '   1: 0500A8C0:C3A2 220210A0:01BB 01 00000000:00000000 02:000000A7 00000000  1000        0 22222 2 0000000000000000 20 4 30 10 -1',
  '   2: 0500A8C0:C3A4 220210A0:01BB 06 00000000:00000000 03:000000A7 00000000     0        0 0 3 0000000000000000',
].join('\n');

const TABLE6 = [
  '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
  '   0: 00000000000000000000000001000000:0BBA 00004726000000001000000022006810:01BB 02 00000000:00000000 00:00000000 00000000  1000        0 33333 1 0000000000000000 20 0 0 10 -1',
  '   1: 0000000000000000FFFF00000100007F:0BBA 0000000000000000FFFF00000200007F:C001 01 00000000:00000000 00:00000000 00000000  1000        0 44444 1 0000000000000000 20 0 0 10 -1',
].join('\n');

const call = (over: Partial<OutsideCall> = {}): OutsideCall => ({ ip: '104.16.2.34', port: 443, pid: 9, command: 'npm ci', test: 'apps/a/src/a.integration.test.ts', ...over });

describe('the connections a computer has open', () => {
  it('are read with whom they reach and whose they are, leaving out what only listens and what has ended', () => {
    expect(socketsIn(TABLE)).toEqual([{ ip: '160.16.2.34', port: 443, uid: 1000, inode: '22222', local: '0500A8C0:C3A2' }]);
  });

  it('are read over IPv6 too, one still being opened included, and an IPv4 address inside IPv6 is read as IPv4', () => {
    expect(socketsIn(TABLE6).map(({ ip, port }) => ({ ip, port }))).toEqual([{ ip: '2647:0:0:0:0:10:1068:22', port: 443 }, { ip: '127.0.0.2', port: 49153 }]);
  });

  it('refuses an address it cannot read', () => {
    expect(() => addressOf('zz')).toThrow('zz is no address of /proc/net/tcp');
  });
});

describe('what is outside', () => {
  it.each(['104.16.2.34', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700:0:0:0:0:6810:22'])('%s is', (ip) => {
    expect(isOutside(ip)).toBe(true);
  });

  it.each(['127.0.0.1', '0.0.0.0', '10.42.0.7', '172.17.0.1', '172.31.255.1', '192.168.0.5', '169.254.1.1', '100.64.0.2', '224.0.0.251', '255.255.255.255', '192.0.2.4', '198.51.100.4', '203.0.113.4', '0:0:0:0:0:0:0:1', '0:0:0:0:0:0:0:0', 'fe80:0:0:0:0:0:0:1', 'fd12:0:0:0:0:0:0:1', 'ff02:0:0:0:0:0:0:fb', '2001:db8:0:0:0:0:0:1'])('%s is not', (ip) => {
    expect(isOutside(ip)).toBe(false);
  });
});

describe('what a layer is told of the calls its tests made outside', () => {
  it('is nothing when there were none', () => {
    expect(verdictOn('container', [], [])).toEqual({ allowed: [], refused: [] });
  });

  it('names each test once per program and address, with how often', () => {
    const { refused } = verdictOn('integration', [call(), call({ pid: 10 }), call({ test: undefined, command: 'helm pull traefik', ip: '185.199.108.153' })], []);
    expect(refused).toEqual([
      'apps/a/src/a.integration.test.ts: npm ci reached 104.16.2.34:443, 2 times',
      'the integration layer\'s setup: helm pull traefik reached 185.199.108.153:443',
    ]);
  });

  it('lets through only the test and the program the list names, saying why', () => {
    const allowed = [{ test: 'apps/a/src/a.integration.test.ts', program: 'npm', host: 'registry.npmjs.org', why: 'it proves npm itself' }];
    const verdict = verdictOn('integration', [call(), call({ command: 'curl https://x' }), call({ test: 'apps/a/src/b.integration.test.ts' })], allowed);
    expect(verdict.allowed).toEqual(['apps/a/src/a.integration.test.ts: npm ci reached 104.16.2.34:443, allowed for registry.npmjs.org: it proves npm itself']);
    expect(verdict.refused).toHaveLength(2);
  });

  it('lets through what one layer\'s setup is named for, and not the same program in another layer\'s setup or in a test', () => {
    const allowed = [{ setupOf: 'container', program: 'node', host: 'repo.almalinux.org', why: 'it asks what is new' }];
    const setup = call({ test: undefined, command: 'node vitest run' });
    expect(verdictOn('container', [setup], allowed).allowed).toEqual(['the container layer\'s setup: node vitest run reached 104.16.2.34:443, allowed for repo.almalinux.org: it asks what is new']);
    expect(verdictOn('unit', [setup], allowed).refused).toHaveLength(1);
    expect(verdictOn('container', [{ ...setup, test: 'apps/a/src/a.container.test.ts' }], allowed).refused).toHaveLength(1);
  });

  it('knows a program by its name, whatever folder it runs from', () => {
    expect(callSaid(call({ command: '/usr/bin/curl -sS https://x' }))).toContain('/usr/bin/curl -sS https://x reached 104.16.2.34:443');
    const allowed = [{ test: 'apps/a/src/a.integration.test.ts', program: 'curl', host: 'x', why: 'y' }];
    expect(verdictOn('integration', [call({ command: '/usr/bin/curl -sS https://x' })], allowed).refused).toEqual([]);
  });
});
