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

async function begun(cgroup: string, answer: ProcessResult | Error, watchdog = answered('active\n')): Promise<Began> {
  const asked: string[] = [];
  const replacedBy: string[][] = [];
  const said: string[] = [];
  const run = async (one: ProcessRun): Promise<ProcessResult> => {
    asked.push([one.command, ...one.args].join(' '));
    if (one.args.includes('is-active')) return watchdog;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const ended = await inItsOwnGroup({ repo: '/koala', code: () => 'c0de' }, {
    cgroup: () => cgroup, processes: { run }, pid: 4242, node: ['/bin/node', '--import', 'tsx'], program: ['/koala/tests/soak.ts', '--stop-at-first'],
    replace: (command) => { replacedBy.push([...command]); throw new Error(REPLACED); }, say: (line) => { said.push(line); },
  }).then((group) => ({ group }), (err: Error) => (err.message === REPLACED ? {} : { refused: err.message }));
  return { asked, replacedBy, said: said.join('\n'), ...ended };
}

describe('the soak started outside a memory group of its own', () => {
  it.each([['a terminal', TERMINAL], ['the nightly service', SERVICE]])('becomes, from %s, the small process that records how it ends, kept out of what the watchdog may end, which starts the same soak with its flags', async (_, cgroup) => {
    const { replacedBy, refused } = await begun(cgroup, answered('auto\n'));
    expect(refused).toBeUndefined();
    expect(replacedBy).toHaveLength(1);
    const [command] = replacedBy;
    expect(command!.slice(0, 11)).toEqual(['systemd-run', '--user', '--scope', '--quiet', '--unit=koala-soak-4242-record.scope', '-p', 'ManagedOOMPreference=omit', '--', '/bin/node', '--import', 'tsx']);
    expect(command![11]).toMatch(/\/tests\/soak-recorder\.ts$/);
    expect(command!.slice(12)).toEqual(['koala-soak-4242.scope', '/koala', 'c0de', '/bin/node', '--import', 'tsx', '/koala/tests/soak.ts', '--stop-at-first']);
  });

  it('refuses with systemd\'s own reason where the person has no systemd session, and starts nothing', async () => {
    const { replacedBy, refused } = await begun(TERMINAL, answered('', 1, 'Failed to connect to user scope bus: $XDG_RUNTIME_DIR not defined\n'));
    expect(refused).toMatch(/memory group of its own.*Failed to connect to user scope bus: \$XDG_RUNTIME_DIR not defined/s);
    expect(replacedBy).toEqual([]);
  });

  it('refuses on a computer without systemd, and starts nothing', async () => {
    const missing = new ProcessNotStarted({ command: 'systemctl', args: [] }, new Error('spawn systemctl ENOENT'));
    const { replacedBy, refused } = await begun(TERMINAL, missing);
    expect(refused).toMatch(/memory group of its own.*spawn systemctl ENOENT/s);
    expect(replacedBy).toEqual([]);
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
    const { said, group, refused } = await begun(SCOPE, answered('kill\n'), watchdog);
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
