import { describe, expect, it } from 'vitest';
import type { Watch } from './informer.js';
import { unitJournal, unitJournalArgs, type FollowProcess } from './unit-journal.js';

interface Followed {
  file: string;
  args: readonly string[];
  say(line: string): void;
  end(code: number, stderr: string): void;
  stopped: boolean;
}

function fakeJournal(): { follow: FollowProcess; followed: Followed[] } {
  const followed: Followed[] = [];
  return {
    followed,
    follow: async (file, args, heard): Promise<Watch> => {
      let ended: (end: { code: number; stderr: string }) => void = () => undefined;
      const promised = new Promise<{ code: number; stderr: string }>((resolve) => { ended = resolve; });
      const one: Followed = { file, args, stopped: false, say: (line) => heard(`${line}\n`), end: (code, stderr) => ended({ code, stderr }) };
      followed.push(one);
      return { stop: () => { one.stopped = true; ended({ code: 143, stderr: '' }); }, ended: promised };
    },
  };
}

const heardBy = () => {
  const changes: string[] = [];
  const broken: string[] = [];
  let brokeNow: (why: string) => void = () => undefined;
  const whenBroken = new Promise<string>((resolve) => { brokeNow = resolve; });
  return { changes, broken, whenBroken, listener: { change: (line: string) => { changes.push(line); }, broke: (why: string) => { broken.push(why); brokeNow(why); } } };
};

const systemd = (message: string): string => JSON.stringify({ SYSLOG_IDENTIFIER: 'systemd', _PID: '1', MESSAGE: message });
const k3sLogs = (message: string): string => JSON.stringify({ SYSLOG_IDENTIFIER: 'k3s', _PID: '4242', MESSAGE: message });
const turn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

describe('a unit\'s journal', () => {
  it('follows the journal through the one sudo entry, opening with its last entry', async () => {
    const journal = fakeJournal();
    unitJournal(journal.follow, 'k3s', { sudo: true })(heardBy().listener);
    await turn();
    expect(unitJournalArgs('k3s')).toEqual(['--unit', 'k3s', '--follow', '--lines', '1', '--output', 'json', '--no-pager']);
    expect(journal.followed.map((one) => [one.file, ...one.args])).toEqual([['sudo', '-n', 'journalctl', ...unitJournalArgs('k3s')]]);
  });

  it('passes on the entry the journal opens with, whoever wrote it, then only systemd\'s own lines about the unit, never each line the unit logs', async () => {
    const journal = fakeJournal();
    const { changes, listener } = heardBy();
    unitJournal(journal.follow, 'k3s')(listener);
    await turn();
    const [followed] = journal.followed;
    followed!.say(k3sLogs('I1210 the last line k3s logged'));
    followed!.say(k3sLogs('I1210 a line after it'));
    followed!.say(systemd('k3s.service: Failed with result \'exit-code\'.'));
    followed!.say(JSON.stringify({ SYSLOG_IDENTIFIER: 'other', _PID: '1', MESSAGE: 'Stopped k3s.service.' }));
    expect(changes).toEqual(['I1210 the last line k3s logged', 'k3s.service: Failed with result \'exit-code\'.', 'Stopped k3s.service.']);
  });

  it('skips a line that is not a journal entry, saying so once, and goes on hearing the unit', async () => {
    const journal = fakeJournal();
    const said: string[] = [];
    const { changes, broken, listener } = heardBy();
    unitJournal(journal.follow, 'k3s', { say: (line) => said.push(line) })(listener);
    await turn();
    const [followed] = journal.followed;
    followed!.say(systemd('k3s.service: Started.'));
    followed!.say('{"MESSAGE": "cut off');
    followed!.say('{also not json');
    followed!.say(systemd('k3s.service: Failed with result \'exit-code\'.'));
    expect({ changes, broken, said: said.length }).toEqual({ changes: ['k3s.service: Started.', 'k3s.service: Failed with result \'exit-code\'.'], broken: [], said: 1 });
    expect(said[0]).toContain('{"MESSAGE": "cut off');
  });

  it('ends saying to run the command from My Machines again when the sudo rule does not let it read the journal yet, and with the journal\'s own words otherwise', async () => {
    const refused = fakeJournal();
    const first = heardBy();
    unitJournal(refused.follow, 'k3s', { sudo: true })(first.listener);
    await turn();
    refused.followed[0]!.end(1, 'sudo: a password is required\n');
    expect(await first.whenBroken).toBe('this machine\'s sudo rule does not let Koala read the journal of k3s yet, so the end of its unit cannot be heard: run the command from My Machines again (sudo: a password is required)');
    const other = fakeJournal();
    const second = heardBy();
    unitJournal(other.follow, 'k3s', { sudo: true })(second.listener);
    await turn();
    other.followed[0]!.end(1, 'Failed to open journal: No such file or directory\n');
    expect(await second.whenBroken).toBe('the journal of k3s ended (exit 1): Failed to open journal: No such file or directory');
  });

  it('ends saying why when the journal cannot be followed at all', async () => {
    const { whenBroken, listener } = heardBy();
    const missing: FollowProcess = () => Promise.reject(new Error('journalctl could not start: spawn journalctl ENOENT'));
    unitJournal(missing, 'k3s')(listener);
    expect(await whenBroken).toBe('the journal of k3s could not be followed: journalctl could not start: spawn journalctl ENOENT');
  });

  it('stops following when closed, and says nothing after', async () => {
    const journal = fakeJournal();
    const { changes, broken, listener } = heardBy();
    const subscription = unitJournal(journal.follow, 'k3s')(listener);
    await turn();
    subscription.close();
    expect(journal.followed[0]!.stopped).toBe(true);
    await turn();
    expect({ changes, broken }).toEqual({ changes: [], broken: [] });
  });
});
