import { readFileSync } from 'node:fs';
import { ProcessNotStarted, type ProcessResult, type ProcessRun } from '@koala/engine-core/processes';
import { describe, expect, it } from 'vitest';
import { inItsOwnGroup } from './own-group.js';

const TERMINAL = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-org.kde.konsole-24045.scope/tab(796164).scope\n';
const SCOPE = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/koala-soak-4242.scope\n';
const SERVICE = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/koala-soak.service\n';

const answered = (stdout: string, code = 0, stderr = ''): ProcessResult => ({ code, stdout, stderr });

async function begun(cgroup: string, answer: ProcessResult | Error): Promise<{ asked: string[]; replacedBy: string[][]; said: string[]; refused?: string }> {
  const asked: string[] = [];
  const replacedBy: string[][] = [];
  const said: string[] = [];
  const run = async (one: ProcessRun): Promise<ProcessResult> => {
    asked.push([one.command, ...one.args].join(' '));
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const refused = await inItsOwnGroup({
    cgroup: () => cgroup, processes: { run }, pid: 4242, program: ['/bin/node', '--import', 'tsx', '/koala/tests/soak.ts', '--stop-at-first'],
    replace: (command) => { replacedBy.push([...command]); }, say: (line) => { said.push(line); },
  }).then(() => undefined, (err: Error) => err.message);
  return { asked, replacedBy, said, ...(refused === undefined ? {} : { refused }) };
}

describe('the soak started from a terminal', () => {
  it('becomes the same soak, its flags kept, in a memory group of its own that the watchdog watches', async () => {
    const { replacedBy, refused } = await begun(TERMINAL, answered('auto\n'));
    expect(refused).toBeUndefined();
    expect(replacedBy).toEqual([[
      'systemd-run', '--user', '--scope', '--quiet', '--unit=koala-soak-4242.scope', '-p', 'ManagedOOMMemoryPressure=kill', '--',
      '/bin/node', '--import', 'tsx', '/koala/tests/soak.ts', '--stop-at-first',
    ]]);
  });

  it('says before it starts that a memory shortage ends it and not the terminal, and where that can be read afterwards', async () => {
    const { said } = await begun(TERMINAL, answered('auto\n'));
    expect(said.join('\n')).toMatch(/runs short of memory.*ends the soak.*not your terminal/s);
    expect(said.join('\n')).toContain('journalctl --user -u koala-soak-4242.scope');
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

describe('the soak already in a memory group of its own', () => {
  it.each([['the one it made for itself', SCOPE, 'koala-soak-4242.scope'], ['the nightly service', SERVICE, 'koala-soak.service']])('goes on in %s once systemd says the watchdog watches it, never wrapped twice', async (_, cgroup, unit) => {
    const { asked, replacedBy, said, refused } = await begun(cgroup, answered('kill\n'));
    expect(refused).toBeUndefined();
    expect(asked).toEqual([`systemctl --user show -p ManagedOOMMemoryPressure --value ${unit}`]);
    expect(replacedBy).toEqual([]);
    expect(said).toEqual([]);
  });

  it('refuses in a nightly service installed before the watchdog watched it, naming the command that installs it again', async () => {
    const { replacedBy, refused } = await begun(SERVICE, answered('auto\n'));
    expect(refused).toMatch(/koala-soak\.service.*auto.*npm run soak:schedule/s);
    expect(replacedBy).toEqual([]);
  });

  it('refuses in a group of its own that systemd did not set to be watched', async () => {
    const { refused } = await begun(SCOPE, answered('auto\n'));
    expect(refused).toMatch(/koala-soak-4242\.scope.*auto/s);
    expect(refused).not.toContain('soak:schedule');
  });
});

describe('the soak\'s entry', () => {
  it('is in its own group before it looks at anything else, however it was started', () => {
    const entry = readFileSync(new URL('../soak.ts', import.meta.url), 'utf8');
    expect(entry).toMatch(/\ninItsOwnGroup\(\)\.then\(\(\) => sweptAfter\('soak', REPO, main\)\)\.catch\(/);
    expect(entry.match(/sweptAfter\('soak'/g)).toHaveLength(1);
  });
});
