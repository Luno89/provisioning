import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FETCHED_MARK, machineScript } from '@koala/provision';
import { afterEach, describe, expect, it } from 'vitest';
import { runAssembled, spawnScript } from '../../../../tests/coupling/shell-trace.js';

const REPO = path.resolve(import.meta.dirname, '../../../..');
const SCRIPT = path.join(REPO, 'scripts/machine/machine.sh');
const FETCHED_SH = path.join(REPO, 'scripts/lib/fetched.sh');
const ASSEMBLY = { template: SCRIPT, inserted: FETCHED_SH, mark: FETCHED_MARK };
const TEMPLATE = readFileSync(SCRIPT, 'utf8');
const FETCHED = readFileSync(FETCHED_SH, 'utf8');
const NODE_VERSION = /^NODE_VERSION=(\S+)$/m.exec(TEMPLATE)![1]!;
const ROOT = 'http://root.test';
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const served = (home: string): string => {
  const file = path.join(home, 'machine.sh');
  writeFileSync(file, machineScript(TEMPLATE, FETCHED, ROOT));
  return file;
};

function computer(options: { nodeThere?: boolean; bundleSha?: (real: string) => string; transientFails?: number } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'koala-machine-script-'));
  homes.push(home);
  const bin = path.join(home, 'bin');
  const share = path.join(home, '.local/share/koala');
  mkdirSync(bin, { recursive: true });
  if (options.nodeThere !== false) {
    mkdirSync(path.join(share, `node-v${NODE_VERSION}`, 'bin'), { recursive: true });
    symlinkSync(process.execPath, path.join(share, `node-v${NODE_VERSION}`, 'bin', 'node'));
  }
  const staged = path.join(home, 'staged');
  mkdirSync(staged);
  writeFileSync(path.join(staged, 'agent.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(path.join(home, 'handed.json'))}, JSON.stringify({ argv: process.argv.slice(2), path: process.env.PATH }));\n`);
  writeFileSync(path.join(staged, 'package.json'), '{"name":"koala-machine","version":"1.0.0","type":"module"}\n');
  const tarball = path.join(home, 'agent.tgz');
  execFileSync('tar', ['-czf', tarball, '-C', staged, '.']);
  const sha = createHash('sha256').update(readFileSync(tarball)).digest('hex');
  const fetched = path.join(home, 'fetched.log');
  const attempts = path.join(home, 'attempts.count');
  const tool = (name: string, body: string) => { writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
  tool('sleep', 'exit 0');
  tool('curl', [
    'out=""; url=""; write_code=0',
    'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; -w) write_code=1; shift ;; --connect-timeout|-C) shift ;; -*) ;; *) url="$1" ;; esac; shift; done',
    `echo "$url" >> '${fetched}'`,
    `n=0; [ -f '${attempts}' ] && n="$(cat '${attempts}')"; n=$((n + 1)); echo "$n" > '${attempts}'`,
    `if [ "$n" -le ${options.transientFails ?? 0} ]; then echo "connection reset by peer" >&2; exit 56; fi`,
    'case "$url" in',
    `  */api/machines/agent.tgz.sha256) echo "${(options.bundleSha ?? ((real: string) => real))(sha)}  machine-agent.tgz" > "$out" ;;`,
    `  */api/machines/agent.tgz) cp '${tarball}' "$out" ;;`,
    '  https://nodejs.org/*) echo "not node" > "$out" ;;',
    '  *) [ "$write_code" = 1 ] && printf "404"; exit 0 ;;',
    'esac',
    '[ "$write_code" = 1 ] && printf "200"',
  ].join('\n'));
  tool('npm', 'mkdir -p node_modules');
  const run = (args: string[]) => {
    rmSync(path.join(home, 'handed.json'), { force: true });
    const ran = spawnScript(served(home), args, {
      posix: true,
      assembly: ASSEMBLY,
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, XDG_DATA_HOME: path.join(home, '.local/share') },
    });
    const handed = existsSync(path.join(home, 'handed.json')) ? JSON.parse(readFileSync(path.join(home, 'handed.json'), 'utf8')) as { argv: string[]; path: string } : undefined;
    return { code: ran.status, said: `${ran.stdout}${ran.stderr}`, handed };
  };
  return { run, share, sha, fetched: () => (existsSync(fetched) ? readFileSync(fetched, 'utf8').trim().split('\n') : []) };
}

describe('machine.sh, the one-line entry of a machine\'s join', () => {
  it('installs the agent bundle root names, checked by its sha256, and hands the join to it with every argument', async () => {
    const here = computer();
    const ran = here.run(['--yes', '--folder', '/srv/koala', '--adapters', 'none', '--no-service', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(ran.handed?.argv).toEqual(['join', '--url', ROOT, '--yes', '--folder', '/srv/koala', '--adapters', 'none', '--no-service', 'the-code']);
    expect(ran.handed?.path.split(':')[0]).toBe(path.join(here.share, `node-v${NODE_VERSION}`, 'bin'));
    expect(readFileSync(path.join(here.share, 'machine', 'bundle.sha256'), 'utf8')).toBe(`${here.sha}\n`);
    expect(ran.said).toContain('your own Node.js is left as it is');
  });

  it('fetches from the Koala the person names with --url, and hands that on', async () => {
    const here = computer();
    const ran = here.run(['--url', ROOT, 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(here.fetched()).toEqual([`${ROOT}/api/machines/agent.tgz.sha256`, `${ROOT}/api/machines/agent.tgz`]);
    expect(ran.handed?.argv.slice(0, 3)).toEqual(['join', '--url', ROOT]);
    expect(ran.handed?.argv.slice(-3)).toEqual(['--url', ROOT, 'the-code']);
  });

  it('keeps the agent it already has when root serves the same one', async () => {
    const here = computer();
    here.run(['--url', ROOT, 'first-code']);
    const again = here.run(['--url', ROOT, 'second-code']);
    expect(again.code, again.said).toBe(0);
    expect(here.fetched().filter((url) => url.endsWith('/agent.tgz'))).toHaveLength(1);
    expect(again.handed?.argv.at(-1)).toBe('second-code');
  });

  it('installs nothing and runs nothing when the bundle is not the one root named', async () => {
    const here = computer({ bundleSha: () => '0'.repeat(64) });
    const ran = here.run(['--url', ROOT, 'the-code']);
    expect(ran.code).not.toBe(0);
    expect(ran.said).toContain('the machine agent Koala sent is not the one it built (its sha256 differs); nothing was installed');
    expect(existsSync(path.join(here.share, 'machine'))).toBe(false);
    expect(ran.handed).toBeUndefined();
  });

  it('installs nothing when the Node.js it downloads is not the one Koala pins', async () => {
    const here = computer({ nodeThere: false });
    const ran = here.run(['--url', ROOT, 'the-code']);
    expect(ran.code).not.toBe(0);
    expect(ran.said).toContain('the Node.js download is not the one Koala pins (its sha256 differs); nothing was installed');
    expect(existsSync(path.join(here.share, `node-v${NODE_VERSION}`))).toBe(false);
    expect(ran.handed).toBeUndefined();
  });

  it('retries a cut-off download through the shared fetched helper and finishes the install', async () => {
    const here = computer({ transientFails: 1 });
    const ran = here.run(['--url', ROOT, 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(ran.said).toContain('the connection to it was cut off (curl 56); asking again in 1 s');
    expect(here.fetched()).toEqual([`${ROOT}/api/machines/agent.tgz.sha256`, `${ROOT}/api/machines/agent.tgz.sha256`, `${ROOT}/api/machines/agent.tgz`]);
    expect(ran.handed?.argv.at(-1)).toBe('the-code');
  });

  it('downloads the agent through a connection cut off on its first ask, checking its sha256, with the real curl', async () => {
    const here = computer();
    const home = path.dirname(path.dirname(path.dirname(here.share)));
    const tarball = readFileSync(path.join(home, 'agent.tgz'));
    const asked: string[] = [];
    const resets = new Set(['/api/machines/agent.tgz.sha256', '/api/machines/agent.tgz']);
    const server = createServer((req, res) => {
      asked.push(req.url!);
      if (resets.delete(req.url!)) { req.socket.destroy(); return; }
      if (req.url === '/api/machines/agent.tgz.sha256') res.end(`${here.sha}  machine-agent.tgz\n`);
      else if (req.url === '/api/machines/agent.tgz') res.end(tarball);
      else { res.writeHead(404); res.end(); }
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const bin = path.join(home, 'bin');
    rmSync(path.join(bin, 'curl'));
    const script = path.join(home, 'served.sh');
    writeFileSync(script, machineScript(TEMPLATE, FETCHED, url));
    const shell = runAssembled(script, ASSEMBLY, ['the-code'], { posix: true });
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, XDG_DATA_HOME: path.join(home, '.local/share'), ...shell.env };
    const ran = await promisify(execFile)(shell.command, shell.args, { env }).then(
      ({ stdout, stderr }) => ({ code: 0, said: `${stdout}${stderr}` }),
      (failed: { code?: number; stdout?: string; stderr?: string }) => ({ code: failed.code ?? 1, said: `${failed.stdout}${failed.stderr}` }),
    ).finally(() => server.close());
    expect(ran.code, ran.said).toBe(0);
    expect(asked.filter((u) => u.endsWith('agent.tgz.sha256'))).toHaveLength(2);
    expect(asked.filter((u) => u.endsWith('/agent.tgz'))).toHaveLength(2);
    expect(ran.said).toContain('the connection to it was cut off');
    expect(readFileSync(path.join(here.share, 'machine', 'bundle.sha256'), 'utf8')).toBe(`${here.sha}\n`);
    expect((JSON.parse(readFileSync(path.join(home, 'handed.json'), 'utf8')) as { argv: string[] }).argv.slice(0, 3)).toEqual(['join', '--url', url]);
  });
});
