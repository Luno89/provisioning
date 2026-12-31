import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GateRecord } from './gates.js';
import { readRecord } from './gate-records.js';

const LIB = new URL('.', import.meta.url).href;
const TSX = import.meta.resolve('tsx');
const folders: string[] = [];

afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function standIn(folder: string, name: string, script: string): void {
  writeFileSync(join(folder, name), `#!/bin/bash\n${script}\n`);
  chmodSync(join(folder, name), 0o755);
}

const MAKES_THE_GROUP = [
  'for arg in "$@"; do shift; case "$arg" in --unit=*) unit="${arg#--unit=}" ;; --) break ;; esac; done',
  'echo "$unit" >> "$STANDIN/units"',
  'KOALA_TEST_CGROUP="0::/user.slice/app.slice/${unit}" exec "$@"',
].join('\n');

const SYSTEMCTL = [
  'case "$*" in',
  '  *is-active*) echo active ;;',
  '  *ManagedOOMMemoryPressure*) case "$KOALA_TEST_CGROUP" in *koala-soak-*) echo kill ;; *) echo auto ;; esac ;;',
  '  *) if [ -e "$STANDIN/cgroup" ]; then printf "ActiveState=active\\nResult=success\\nControlGroup=/../../..$STANDIN/cgroup\\n"; elif [ -e "$STANDIN/memory-ended" ]; then printf "ActiveState=failed\\nResult=oom-kill\\nControlGroup=\\n"; else printf "ActiveState=inactive\\nResult=success\\nControlGroup=\\n"; fi ;;',
  'esac',
].join('\n');

interface Started { pid: number | undefined; said: () => string; heard: (words: string) => Promise<void>; ended: Promise<number | null> }
interface Computer { repo: string; commit: string; folder: string; start: (stage: string) => Started; record: () => GateRecord | undefined; units: () => string[] }

const NO_SESSION = 'echo "Failed to connect to user scope bus via local transport: no session here" >&2; exit 1';

function computer(systemdRun = MAKES_THE_GROUP, systemctl = SYSTEMCTL): Computer {
  const folder = mkdtempSync(join(tmpdir(), 'koala-own-group-'));
  folders.push(folder);
  const bin = join(folder, 'bin');
  const repo = join(folder, 'repo');
  mkdirSync(join(repo, 'tests'), { recursive: true });
  mkdirSync(bin);
  standIn(bin, 'systemctl', systemctl);
  standIn(bin, 'systemd-run', systemdRun);
  standIn(bin, 'journalctl', 'if [ -e "$STANDIN/memory-ended" ]; then echo "koala-soak: systemd-oomd killed 3 process(es) in this unit."; fi');
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  for (const ledger of ['LAST-PASSED.md', 'last-passed.json', 'test-failures.json']) writeFileSync(join(repo, 'tests', ledger), '{}\n');
  git('add', '-A');
  git('commit', '-qm', 'the commit it soaks');
  const commit = git('rev-parse', 'HEAD');
  const soak = join(folder, 'soak.mts');
  writeFileSync(soak, `
    import { writeFileSync } from 'node:fs';
    import { inItsOwnGroup } from '${LIB}own-group.ts';
    import { soakBegun } from '${LIB}soak-ending.ts';
    import { readRecord, writeRecord } from '${LIB}gate-records.ts';
    const repo = ${JSON.stringify(repo)};
    const commit = ${JSON.stringify(commit)};
    const group = await inItsOwnGroup({ repo, code: () => commit }, { cgroup: () => process.env.KOALA_TEST_CGROUP });
    const begun = soakBegun(readRecord(repo, commit) ?? { commit }, group, new Date().toISOString());
    writeRecord(repo, { ...begun, soaking: { ...begun.soaking, running: ['test:release-live'] } });
    writeFileSync(repo + '/tests/LAST-PASSED.md', 'v1-live passed');
    const stage = process.argv[2];
    if (stage === 'fails') process.exit(1);
    if (stage === 'cleans') process.on('SIGINT', () => { console.log('its VMs are cleaned up'); process.exit(130); });
    if (stage === 'runs a suite') {
      const { spawn, spawnSync } = await import('node:child_process');
      const { mkdirSync } = await import('node:fs');
      const folder = process.env.STANDIN;
      mkdirSync(folder + '/cgroup');
      writeFileSync(folder + '/cgroup/memory.events', 'oom 0\\noom_kill 0\\n');
      const apart = spawn('sleep', ['infinity'], { detached: true, stdio: 'ignore' });
      spawnSync('bash', ['-c', 'trap \\'echo "the suite cleaned its VMs"; kill -0 $1 && echo "what runs apart was left alone"; kill $1 $!; exit 143\\' TERM; echo "a suite runs"; sleep infinity & wait', String(process.pid), String(apart.pid)], { stdio: ['ignore', 'inherit', 'inherit'] });
    }
    setInterval(() => {}, 1000);
    console.log('soaking as ' + process.pid + ' with ' + stage);
  `);
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: folder, TMPDIR: folder, STANDIN: folder, KOALA_TEST_CGROUP: '0::/user.slice/app.slice/terminal.scope' };
  return {
    repo, commit, folder,
    record: () => readRecord(repo, commit),
    units: () => (existsSync(join(folder, 'units')) ? readFileSync(join(folder, 'units'), 'utf8').trim().split('\n') : []),
    start: (stage) => {
      const started = spawn(process.execPath, ['--import', TSX, soak, stage], { env, cwd: repo, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let said = '';
      const waiting: { words: string; done: () => void }[] = [];
      for (const stream of [started.stdout, started.stderr]) {
        stream.setEncoding('utf8').on('data', (chunk: string) => {
          said += chunk;
          for (const one of waiting) if (said.includes(one.words)) one.done();
        });
      }
      const ended = once(started, 'close').then(([code]) => code as number | null);
      const tooSoon = (words: string): Promise<never> => ended.then((code) => { throw new Error(`it ended (${code}) before it said "${words}": ${said}`); });
      return {
        pid: started.pid, said: () => said, ended,
        heard: (words) => Promise.race([tooSoon(words), new Promise<void>((done) => { waiting.push({ words, done }); if (said.includes(words)) done(); })]),
      };
    },
  };
}

const soakPidIn = (said: string): number => Number(/soaking as (\d+)/.exec(said)![1]);

describe('a soak started by the small process that records how it ends', () => {
  it('shows what the soak says as it says it, is told of Ctrl-C with everything else in the terminal, and records that it was stopped once it cleaned up', async () => {
    const { start, record, units, repo } = computer();
    const soak = start('cleans');
    await soak.heard('soaking as');
    expect(soakPidIn(soak.said())).not.toBe(soak.pid);
    process.kill(-soak.pid!, 'SIGINT');
    expect(await soak.ended).toBe(130);
    expect(soak.said()).toContain('its VMs are cleaned up');
    expect(units()).toEqual([`koala-soak-${soak.pid}-try.scope`, `koala-soak-${soak.pid}-record.scope`, `koala-soak-${soak.pid}.scope`]);
    expect(record()!.soaking).toBeUndefined();
    expect(record()!.soakEndings).toEqual([expect.objectContaining({ how: 'stopped', unit: `koala-soak-${soak.pid}.scope`, unfinished: ['test:release-live'] })]);
    expect(execFileSync('git', ['log', '-1', '--format=%s'], { cwd: repo, encoding: 'utf8' })).toMatch(/ending early in the soak, stopped, with release-live not finished/);
  });

  it('hands a stop sent to it alone, as stopping the nightly service does, to the suite the soak is running, and leaves what runs in a process group apart be', async () => {
    const { start, record } = computer();
    const soak = start('runs a suite');
    await soak.heard('a suite runs');
    process.kill(soak.pid!, 'SIGTERM');
    await soak.heard('the suite cleaned its VMs');
    expect(await soak.ended).toBe(143);
    expect(soak.said()).toContain('what runs apart was left alone');
    expect(record()!.soakEndings).toEqual([expect.objectContaining({ how: 'stopped' })]);
  });

  it('outlives a soak whose whole group is ended for memory, and records that the watchdog ended it', async () => {
    const { start, record, folder } = computer();
    const soak = start('runs');
    await soak.heard('soaking as');
    writeFileSync(join(folder, 'memory-ended'), '');
    process.kill(soakPidIn(soak.said()), 'SIGKILL');
    expect(await soak.ended).toBe(137);
    expect(record()!.soakEndings).toEqual([expect.objectContaining({ how: 'watchdog', unfinished: ['test:release-live'] })]);
    expect(record()!.failed).toEqual([expect.objectContaining({ script: 'test:release-live', why: [expect.stringContaining('not finished: the memory watchdog')] })]);
    expect(soak.said()).toContain('the memory watchdog ended the soak\'s group');
  });

  it('records a soak that failed by itself as failed, ends with its exit code, and commits no ledger of its own', async () => {
    const { start, record, repo, commit } = computer();
    const soak = start('fails');
    expect(await soak.ended).toBe(1);
    expect(record()!.soakEndings).toEqual([expect.objectContaining({ how: 'failed' })]);
    expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()).toBe(commit);
  });

  it('soaks in the terminal\'s own group where there is no session, says so, cleans up at Ctrl-C and records that it was stopped, asking systemd nothing more', async () => {
    const { start, record, units } = computer(MAKES_THE_GROUP, NO_SESSION);
    const soak = start('cleans');
    await soak.heard('soaking as');
    expect(soak.said()).toContain('(Failed to connect to user scope bus via local transport: no session here), so it runs in the terminal\'s own group');
    process.kill(-soak.pid!, 'SIGINT');
    expect(await soak.ended).toBe(130);
    expect(soak.said()).toContain('its VMs are cleaned up');
    expect(units()).toEqual([]);
    expect(record()!.soakEndings).toEqual([expect.objectContaining({ how: 'stopped', unit: `koala-soak-${soak.pid}`, ungrouped: 'Failed to connect to user scope bus via local transport: no session here' })]);
  });

  it('hands a stop sent to it alone to the suite there too, and records one that failed, and one that was killed without guessing why', async () => {
    const stopped = computer(MAKES_THE_GROUP, NO_SESSION);
    const suite = stopped.start('runs a suite');
    await suite.heard('a suite runs');
    process.kill(suite.pid!, 'SIGTERM');
    await suite.heard('the suite cleaned its VMs');
    expect(await suite.ended).toBe(143);
    const failed = computer(MAKES_THE_GROUP, NO_SESSION);
    expect(await failed.start('fails').ended).toBe(1);
    expect(failed.record()!.soakEndings).toEqual([expect.objectContaining({ how: 'failed' })]);
    const killed = computer(MAKES_THE_GROUP, NO_SESSION);
    const soak = killed.start('runs');
    await soak.heard('soaking as');
    process.kill(soakPidIn(soak.said()), 'SIGKILL');
    expect(await soak.ended).toBe(137);
    expect(killed.record()!.soakEndings).toEqual([expect.objectContaining({ how: 'killed' })]);
    expect(soak.said()).toContain('nothing here can say whether for memory');
  });

  it('never soaks when systemd is there and fails to make the group, and ends failing with systemd\'s reason', async () => {
    const { start, record } = computer('echo "Failed to start transient scope unit: refused here" >&2; exit 1');
    const soak = start('runs');
    expect(await soak.ended).toBe(1);
    expect(soak.said()).toContain('refused here');
    expect(soak.said()).not.toContain('soaking as');
    expect(record()).toBeUndefined();
  });
});
