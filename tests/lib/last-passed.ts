export type LastRun = { passed?: string; failed?: string; alone?: true };
export type Ledger = { [script: string]: LastRun };

const day = (at: string | undefined): string => (at ? at.slice(0, 16).replace('T', ' ') : '—');

export function tableOf(ledger: Ledger): string {
  const rows = Object.entries(ledger).sort(([a], [b]) => a.localeCompare(b));
  return [
    '# When each live and integration script last passed',
    '',
    'Written by `tests/lib/run-live.ts`, which every `npm run test:*-live` and `test:*-integration` script goes through. Times are UTC.',
    '',
    '| Script | Last passed | Last failed |',
    '|---|---|---|',
    ...rows.map(([script, record]) => `| \`${script}\` | ${day(record.passed)}${record.alone ? ', run alone' : ''} | ${day(record.failed)} |`),
    '',
  ].join('\n');
}

export function recorded(ledger: Ledger, script: string, passed: boolean, at: string, alone: boolean): Ledger {
  const current = ledger[script] ?? {};
  if (!passed) return { ...ledger, [script]: { ...current, failed: at } };
  const { alone: _before, ...kept } = current;
  return { ...ledger, [script]: { ...kept, passed: at, ...(alone ? { alone: true as const } : {}) } };
}
