import { readFileSync } from 'node:fs';
import { ProcessNotStarted, type ProcessResult, type ProcessRun } from '@koala/engine-core/processes';
import { describe, expect, it } from 'vitest';
import { inItsOwnGroup, type SoakGroup } from './own-group.js';

const TERMINAL = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-org.kde.konsole-24045.scope/tab(796164).scope\n';
const SCOPE = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/koala-soak-4242.scope\n';
const SERVICE = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/koala-soak.service\n';
const REPLACED = 'it became another program';

const answered = (stdout: string, code = 0, stderr = ''): ProcessResult => ({ code, stdout, stderr });

interface Began { asked: string[]; replacedBy: string[][]; said: string; group?: SoakGroup; refused?: string }

const absent = (command: string): ProcessNotStarted => new ProcessNotStarted({ command, args: [] }, Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' }));

interface Answers { watchdog?: ProcessResult; made?: ProcessResult | Error; handed?: string }

async function begun(cgroup: string, answer: ProcessResult | Error, { watchdog = answered('active\n'), made = answered(''), handed }: Answers = {}): Promise<Began> {
  const asked: string[] = [];
  const replacedBy: string[][] = [];
  const said: string[] = [];
  const run = async (one: ProcessRun): Promise<ProcessResult> => {
    asked.push([one.command, ...one.args].join(' '));
    if (one.args.includes('is-active')) return watchdog;
    const given = one.command === 'systemd-run' ? made : answer;
    if (given instanceof Error) throw given;
    return given;
  };
  const ended = await inItsOwnGroup({ repo: '/koala', code: () => 'c0de' }, {
    cgroup: () => cgroup, processes: { run }, pid: 4242, parent: 77, env: handed === undefined ? {} : { KOALA_SOAK_UNGROUPED: handed }, node: ['/bin/node', '--import', 'tsx'], program: ['/koala/tests/soak.ts', '--stop-at-first'],
    replace: (command) => { replacedBy.push([...command]); throw new Error(REPLACED); }, say: (line) => { said.push(line); },
  }).then((group) => ({ group }), (err: Error) => (err.message === REPLACED ? {} : { refused: err.message }));
  return { asked, replacedBy, said: said.join('\n'), ...ended };
}

describe('the soak started outside a memory group of its own', () => {
  it.each([['a terminal', TERMINAL], ['the nightly service', SERVICE]])('becomes, from %s, the small process that records how it ends, kept out of what the watchdog may end, which starts the same soak with its flags', async (_, cgroup) => {
    const { asked, replacedBy, refused } = await begun(cgroup, answered('auto\n'));
    expect(refused).toBeUndefined();
    expect(asked.at(-1)).toBe('systemd-run --user --scope --quiet --unit=koala-soak-4242-try.scope -p CollectMode=inactive-or-failed -p ManagedOOMPreference=omit -p ManagedOOMMemoryPressure=kill -p OOMPolicy=stop -- true');
    expect(replacedBy).toHaveLength(1);
    const [command] = replacedBy;
    expect(command!.slice(0, 11)).toEqual(['systemd-run', '--user', '--scope', '--quiet', '--unit=koala-soak-4242-record.scope', '-p', 'ManagedOOMPreference=omit', '--', '/bin/node', '--import', 'tsx']);
    expect(command![11]).toMatch(/\/tests\/soak-recorder\.ts$/);
    expect(command!.slice(12)).toEqual(['koala-soak-4242.scope', '/koala', 'c0de', '', '/bin/node', '--import', 'tsx', '/koala/tests/soak.ts', '--stop-at-first']);
  });

  it.each([
    ['the person has no systemd session', answered('', 1, 'Failed to connect to user scope bus via local transport: $XDG_RUNTIME_DIR not defined\n'), answered(''), 'Failed to connect to user scope bus via local transport: $XDG_RUNTIME_DIR not defined'],
    ['the computer was not started by systemd', answered('', 1, 'System has not been booted with systemd as init system (PID 1). Can\'t operate.\n'), answered(''), 'System has not been booted with systemd as init system (PID 1). Can\'t operate.'],
    ['there is no systemd', absent('systemctl'), answered(''), 'systemctl could not start: spawn systemctl ENOENT'],
    ['there is no systemd-run', answered('auto\n'), absent('systemd-run'), 'systemd-run could not start: spawn systemd-run ENOENT'],
    ['systemd is too old to know what the group needs', answered('auto\n'), answered('', 1, 'Unknown assignment: ManagedOOMPreference=omit\n'), 'Unknown assignment: ManagedOOMPreference=omit'],
  ])('is started where it is, by the same small process, where %s, handing on systemd\'s own reason', async (_, answer, made, reason) => {
    const { replacedBy, refused } = await begun(TERMINAL, answer, { made });
    expect(refused).toBeUndefined();
    expect(replacedBy).toHaveLength(1);
    const [command] = replacedBy;
    expect(command!.slice(0, 3)).toEqual(['/bin/node', '--import', 'tsx']);
    expect(command![3]).toMatch(/\/tests\/soak-recorder\.ts$/);
    expect(command!.slice(4)).toEqual(['koala-soak-4242', '/koala', 'c0de', reason, '/bin/node', '--import', 'tsx', '/koala/tests/soak.ts', '--stop-at-first']);
  });

  it.each([
    ['answers with an error of its own', answered('', 1, 'Failed to get properties: Connection timed out\n'), answered(''), /Connection timed out/],
    ['knows what the group needs and still fails to make it', answered('auto\n'), answered('', 1, 'Failed to start transient scope unit: Unit was already loaded.\n'), /Unit was already loaded/],
  ])('refuses, starting nothing, where the person\'s systemd is there and %s', async (_, answer, made, reason) => {
    const { replacedBy, refused } = await begun(TERMINAL, answer, { made });
    expect(refused).toMatch(/memory group of its own/);
    expect(refused).toMatch(reason);
    expect(replacedBy).toEqual([]);
  });
});

describe('the soak where no memory group can be made', () => {
  const handed = (recorder: number): string => JSON.stringify({ recorder, unit: 'koala-soak-4242', reason: 'there is no systemd here' });

  it('runs in the terminal\'s own group, saying what a shortage may take with it, that nothing outside records that, and why', async () => {
    const { asked, replacedBy, said, group, refused } = await begun(TERMINAL, absent('systemctl'), { handed: handed(77) });
    expect(refused).toBeUndefined();
    expect(asked).toEqual([]);
    expect(replacedBy).toEqual([]);
    expect(group).toEqual({ unit: 'koala-soak-4242', ungrouped: 'there is no systemd here' });
    expect(said).toBe('this computer cannot give the soak a memory group of its own (there is no systemd here), so it runs in the terminal\'s own group: a memory shortage may end the terminal and the soak with it, and nothing outside that group would record how it ended. A soak that finishes, fails or is stopped is recorded as always');
  });

  it('believes only the small process that started it, so what is left in an environment never skips the group', async () => {
    const { replacedBy } = await begun(TERMINAL, answered('auto\n'), { handed: handed(78) });
    expect(replacedBy[0]![0]).toBe('systemd-run');
  });
});

describe('the soak in the memory group of its own', () => {
  it('goes on there, never wrapped twice, saying that a memory shortage ends it and not the terminal, and that how it ended is recorded', async () => {
    const { asked, replacedBy, said, group } = await begun(SCOPE, answered('kill\n'));
    expect(asked).toEqual(['systemctl --user show -p ManagedOOMMemoryPressure --value koala-soak-4242.scope', 'systemctl is-active systemd-oomd']);
    expect(replacedBy).toEqual([]);
    expect(group).toEqual({ unit: 'koala-soak-4242.scope', watchdog: 'active' });
    expect(said).toMatch(/runs short of memory.*ends the soak.*not your terminal/s);
    expect(said).toMatch(/recorded/);
  });

  it.each([
    ['is not running', answered('inactive\n', 4), 'inactive'],
    ['cannot be asked about', answered('', 1, 'System has not been booted with systemd\n'), 'System has not been booted with systemd'],
  ])('goes on where the watchdog %s, saying that a shortage is the kernel\'s to settle', async (_, watchdog, state) => {
    const { said, group, refused } = await begun(SCOPE, answered('kill\n'), { watchdog });
    expect(refused).toBeUndefined();
    expect(group).toEqual({ unit: 'koala-soak-4242.scope', watchdog: state });
    expect(said).toContain(`(systemd-oomd) is not running on this computer (${state})`);
    expect(said).toMatch(/nothing here ends a group that runs short of memory.*kernel/s);
    expect(said).not.toContain('the watchdog ends the soak');
  });

  it('refuses in a group of its own that systemd did not set to be watched', async () => {
    const { refused } = await begun(SCOPE, answered('auto\n'));
    expect(refused).toMatch(/koala-soak-4242\.scope.*auto/s);
  });
});

describe('the soak\'s entry', () => {
  it('is in its own group before it looks at anything else, however it was started', () => {
    const entry = readFileSync(new URL('../soak.ts', import.meta.url), 'utf8');
    expect(entry).toMatch(/\ninItsOwnGroup\(\{ repo: REPO, code: \(\) => codeCommitOf\(REPO, git\(REPO, \['rev-parse', 'HEAD'\]\)\) \}\)\n {2}\.then\(\(group\) => sweptAfter\('soak', REPO, \(\) => main\(group\)\)\)\n {2}\.catch\(/);
    expect(entry.match(/sweptAfter\('soak'/g)).toHaveLength(1);
  });
});
