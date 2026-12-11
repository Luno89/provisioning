import type { Source } from '@koala/engine-core/until';
import type { Watch } from './informer.js';
import { lineSplitter } from './lines.js';

export type FollowProcess = (file: string, args: readonly string[], heard: (chunk: string) => void) => Promise<Watch>;

export const unitJournalArgs = (unit: string): string[] => ['--unit', unit, '--follow', '--lines', '1', '--output', 'json', '--no-pager'];

export interface UnitJournal {
  sudo?: boolean;
  say?: (line: string) => void;
}

interface JournalEntry { SYSLOG_IDENTIFIER?: unknown; _PID?: unknown; MESSAGE?: unknown }

const SYSTEMD_PID = '1';
const SHOWN = 200;
const NO_SUDO_RULE = /a password is required|may not run sudo|not allowed to execute/i;
const UNREADABLE = /insufficient permissions|not seeing messages from other users/i;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).trim();

const entryOf = (line: string): { entry: JournalEntry } | { skipped: string } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (err) {
    return { skipped: messageOf(err) };
  }
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? { entry: parsed as JournalEntry } : { skipped: 'it is not an object' };
};

const endedWhy = (unit: string, code: number, stderr: string): string => {
  const last = stderr.split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ?? 'it said nothing';
  if (NO_SUDO_RULE.test(stderr)) return `this machine's sudo rule does not let Koala read the journal of ${unit} yet, so the end of its unit cannot be heard: run the command from My Machines again (${last})`;
  if (UNREADABLE.test(stderr)) return `the journal of ${unit} cannot be read by this user, so the end of its unit cannot be heard: ${last}`;
  return `the journal of ${unit} ended (exit ${code}): ${last}`;
};

export function unitJournal(follow: FollowProcess, unit: string, options: UnitJournal = {}): Source<string> {
  const args = unitJournalArgs(unit);
  return (listener) => {
    let closed = false;
    let watch: Watch | undefined;
    let opened = false;
    let toldSkipped = false;
    const lines = lineSplitter((line) => {
      if (closed || !line.trim()) return;
      const read = entryOf(line);
      if ('skipped' in read) {
        if (toldSkipped) return;
        toldSkipped = true;
        options.say?.(`the journal of ${unit} printed a line that is not a journal entry (${read.skipped}), which is skipped, as are any more like it: ${line.trim().slice(0, SHOWN)}`);
        return;
      }
      const { entry } = read;
      const first = !opened;
      opened = true;
      if (first || entry.SYSLOG_IDENTIFIER === 'systemd' || entry._PID === SYSTEMD_PID) listener.change(String(entry.MESSAGE ?? ''));
    });
    const broke = (why: string): void => {
      if (closed) return;
      closed = true;
      listener.broke(why);
    };
    const following = async (): Promise<void> => {
      watch = await (options.sudo ? follow('sudo', ['-n', 'journalctl', ...args], (chunk) => lines.push(chunk)) : follow('journalctl', args, (chunk) => lines.push(chunk)));
      if (closed) watch.stop();
      const end = await watch.ended;
      lines.end();
      broke(endedWhy(unit, end.code, end.stderr));
    };
    following().catch((err: unknown) => broke(`the journal of ${unit} could not be followed: ${messageOf(err)}`));
    return {
      close: () => {
        closed = true;
        watch?.stop();
      },
    };
  };
}
