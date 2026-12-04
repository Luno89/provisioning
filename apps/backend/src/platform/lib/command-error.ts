
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

const ERROR_PATTERNS = [
  /\bfailed calling webhook\b/i,
  /\bx509:/,
  /\bENOENT\b|\bEACCES\b|\bECONNREFUSED\b/,
  /\berror\b.*\bexit code\b/i,
  /\bfailed\b/i,
];

const MAX_SUMMARY = 2000;
const TAIL_LINES = 3;
const DIAGNOSTIC = /\bError:/;
const IN_BOX = /^(?:[\w.-]+\s+)?[│|](?:\s|$)/;
const STACK_BEFORE_BOX = /^[\w.-]+\s+(?=[│|])/;

const tidy = (line: string): string => line.replace(/^[\s|│╷╵]+/, '').trimEnd();

function detailOf(raw: string[], at: number): string[] {
  if (!IN_BOX.test(raw[at] ?? '')) return [];
  const detail: string[] = [];
  for (const line of raw.slice(at + 1)) {
    if (!IN_BOX.test(line)) break;
    const text = tidy(line.replace(STACK_BEFORE_BOX, ''));
    if (DIAGNOSTIC.test(text)) break;
    if (text) detail.push(text);
  }
  return detail;
}

function diagnostics(raw: string[]): string[] {
  const found = raw.flatMap((line, at) => (DIAGNOSTIC.test(tidy(line)) ? [[tidy(line), ...detailOf(raw, at)].join('\n')] : []));
  return [...new Set(found)];
}

export function salientFailure(stdout: string, stderr: string): string {
  const raw = [...stripAnsi(stderr).split('\n'), ...stripAnsi(stdout).split('\n')];
  const lines = raw.map(tidy).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return '';

  const diagnosed = diagnostics(raw);
  if (diagnosed.length > 0) return diagnosed.join('\n').slice(0, MAX_SUMMARY);
  for (const pattern of ERROR_PATTERNS) {
    const hit = lines.filter((l) => pattern.test(l));
    if (hit.length > 0) return hit.join('\n').slice(0, MAX_SUMMARY);
  }
  return lines.slice(-TAIL_LINES).join('\n').slice(0, MAX_SUMMARY);
}

export class CommandFailedError extends Error {
  override readonly name = 'CommandFailedError';
  readonly command: string;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly logFile: string;

  constructor(command: string, exitCode: number | null, stdout: string, stderr: string, logFile: string) {
    const cause = salientFailure(stdout, stderr);
    super([
      `Command failed: ${command} (exit ${exitCode ?? 'unknown'})`,
      cause,
      logFile ? `Full output: ${logFile}` : '',
    ].filter(Boolean).join('\n'));
    this.command = command;
    this.exitCode = exitCode;
    this.stdout = stdout;
    this.stderr = stderr;
    this.logFile = logFile;
  }
}
