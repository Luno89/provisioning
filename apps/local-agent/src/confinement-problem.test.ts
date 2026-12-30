import { describe, expect, it } from 'vitest';
import { recordingProcesses, type Script } from '@koala/engine-core/testing/processes';
import { BWRAP } from './confinement.js';
import { confinementProblem, USERNS_FILES, type ConfinementCheck } from './confinement-problem.js';

const UBUNTU = 'ID=ubuntu\nID_LIKE=debian\n';
const FEDORA = 'ID=fedora\n';
const ALMA = 'ID="almalinux"\nID_LIKE="rhel centos fedora"\n';

const working: Script = (run) => (run.args[0] === '--version' ? { stdout: 'bubblewrap 0.9.0\n' } : {});

const check = async (script: Script, files: Record<string, string> = {}, over: Partial<ConfinementCheck> = {}) => {
  const processes = recordingProcesses(script);
  const problem = await confinementProblem({ platform: 'linux', home: '/home/ada', processes, read: async (file) => files[file], ...over });
  return { problem, ran: processes.ran };
};

describe('whether this machine can confine what an agent runs', () => {
  it('is no problem once bubblewrap is there, new enough, and really made a sandbox', async () => {
    const { problem, ran } = await check(working);
    expect(problem).toBeUndefined();
    expect(ran.map((run) => run.command)).toEqual([BWRAP, BWRAP]);
    expect(ran[1]!.args).toContain('--unshare-user');
    expect(ran[1]!.args.slice(-2)).toEqual(['--', '/usr/bin/true']);
  });

  it('says bubblewrap is not installed, with the command of this distribution that installs it', async () => {
    const without: Script = () => undefined;
    expect((await check(without, { '/etc/os-release': UBUNTU })).problem).toBe('bubblewrap is not installed here, and coding agents run only inside it. Install it with: sudo apt-get install -y bubblewrap');
    expect((await check(without, { '/etc/os-release': FEDORA })).problem).toContain('sudo dnf install -y bubblewrap');
    expect((await check(without, { '/etc/os-release': ALMA })).problem).toContain('sudo dnf install -y bubblewrap');
    expect((await check(without, { '/etc/os-release': 'ID=arch\n' })).problem).toContain('Install your system\'s bubblewrap package');
  });

  it('says which version is too old and how to update it', async () => {
    const old: Script = (run) => (run.args[0] === '--version' ? { stdout: 'bubblewrap 0.4.1\n' } : {});
    const { problem, ran } = await check(old, { '/etc/os-release': UBUNTU });
    expect(problem).toBe('bubblewrap 0.4.1 is installed here, and coding agents need 0.6.1 or newer. Update it with: sudo apt-get install -y bubblewrap');
    expect(ran).toHaveLength(1);
  });

  const refused: Script = (run) => (run.args[0] === '--version' ? { stdout: 'bubblewrap 0.9.0\n' } : { code: 1, stderr: 'bwrap: setting up uid map: Permission denied\n' });

  it('says AppArmor keeps bubblewrap from working, and that running the join again lets it', async () => {
    const { problem } = await check(refused, { '/etc/os-release': UBUNTU, [USERNS_FILES.appArmor]: '1\n' });
    expect(problem).toContain('AppArmor keeps bubblewrap from making a sandbox here (bwrap exited with 1, saying: bwrap: setting up uid map: Permission denied)');
    expect(problem).toContain('run the command from Machines again');
  });

  it('says user namespaces are turned off, with the command that turns them on', async () => {
    expect((await check(refused, { [USERNS_FILES.most]: '0\n' })).problem).toContain('sudo sysctl -w user.max_user_namespaces=15000');
    expect((await check(refused, { [USERNS_FILES.unprivileged]: '0\n' })).problem).toContain('sudo sysctl -w kernel.unprivileged_userns_clone=1');
  });

  it('says what bubblewrap said when nothing known explains it', async () => {
    expect((await check(refused, { [USERNS_FILES.most]: '15000\n', [USERNS_FILES.appArmor]: '0\n' })).problem).toBe('bubblewrap cannot make a sandbox here, and coding agents run only inside it: bwrap exited with 1, saying: bwrap: setting up uid map: Permission denied');
  });

  it('says how bubblewrap ended when it said nothing, whether it exited or was stopped', async () => {
    const ending = (answer: ReturnType<Script>): Script => (run) => (run.args[0] === '--version' ? { stdout: 'bubblewrap 0.9.0\n' } : answer);
    const refusal = 'bubblewrap cannot make a sandbox here, and coding agents run only inside it: ';
    expect((await check(ending({ code: 137 }))).problem).toBe(`${refusal}bwrap exited with 137, saying nothing`);
    expect((await check(ending({ signal: 'SIGKILL' }))).problem).toBe(`${refusal}bwrap was stopped by SIGKILL, saying nothing`);
    expect((await check(ending({ signal: 'SIGSEGV', stderr: 'half a line\n' }))).problem).toBe(`${refusal}bwrap was stopped by SIGSEGV, saying: half a line`);
  });

  it('says how asking for its version ended, rather than naming a version it never gave', async () => {
    const asked = async (answer: ReturnType<Script>) => {
      const { problem, ran } = await check(() => answer);
      expect(ran).toHaveLength(1);
      return problem;
    };
    const refusal = 'bubblewrap cannot make a sandbox here, and coding agents run only inside it: ';
    expect(await asked({ code: 127, stderr: 'bwrap: error while loading shared libraries: libcap.so.2\n' })).toBe(`${refusal}bwrap --version exited with 127, saying: bwrap: error while loading shared libraries: libcap.so.2`);
    expect(await asked({ signal: 'SIGKILL' })).toBe(`${refusal}bwrap --version was stopped by SIGKILL, saying nothing`);
    expect(await asked({ stdout: 'no number here\n' })).toBe(`${refusal}bwrap --version exited with 0, saying: no number here`);
  });

  it('refuses a computer whose system has no bubblewrap, starting nothing', async () => {
    const { problem, ran } = await check(working, {}, { platform: 'darwin' });
    expect(problem).toBe('coding agents run only inside bubblewrap, which only Linux has, so Koala runs none on this computer');
    expect(ran).toEqual([]);
  });
});
