import { resolve } from 'node:path';
import { followAtOnce } from './at-once.js';
import { followQuiet, runsIn } from './quiet-follow.js';
import { followProgress } from './progress-follow.js';
import { endedRuns, forgetEnded, liveRuns, QUIET_AFTER_MS, runsDir, statusReport } from './test-runs.js';

const USAGE = 'usage: npm run test:status [-- --follow [--after <ms>]]';

function afterOf(args: readonly string[]): number {
  const at = args.indexOf('--after');
  if (at < 0) return QUIET_AFTER_MS;
  const after = Number(args[at + 1]);
  if (!Number.isFinite(after) || after <= 0) throw new Error(USAGE);
  return after;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const args = process.argv.slice(2);
  const [mode, group, after, shown, said] = args;
  if (mode === 'watch') {
    if (!group) throw new Error('watch needs the group of the run it watches for');
    const dir = runsDir();
    const progress = shown === 'progress' ? followProgress({ ...runsIn(dir), ended: () => endedRuns(dir, group) }, (text) => process.stdout.write(text), { group, redraw: process.stdout.isTTY === true }) : undefined;
    const say = (line: string): void => (progress ? progress.say(line) : console.log(line));
    followQuiet(runsIn(dir), ({ line }) => say(`  ${line}`), { group, after: after ? Number(after) : QUIET_AFTER_MS });
    const saying = said ? followAtOnce(said, say) : undefined;
    const ended = (): void => { saying?.stop(); progress?.stop(); forgetEnded(dir, group); process.exit(0); };
    process.stdin.once('end', ended);
    process.once('SIGTERM', ended);
    process.stdin.resume();
  } else if (mode === '--follow') {
    for (const line of statusReport(liveRuns(), Date.now())) console.log(line);
    followQuiet(runsIn(runsDir()), ({ run, line }) => console.log(`${run.checkout} · ${run.workspace} · pid ${run.pid} › ${line}`), { after: afterOf(args) });
  } else if (mode === undefined) {
    for (const line of statusReport(liveRuns(), Date.now())) console.log(line);
  } else {
    throw new Error(USAGE);
  }
}
