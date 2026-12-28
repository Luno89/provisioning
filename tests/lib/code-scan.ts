import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { CommandFailed } from '@koala/provision';
import { isMap, parse, parseDocument } from 'yaml';

export const REVIEWED_FILE = 'semgrep.toml';

const LANGUAGES = ['bash', 'dockerfile', 'html', 'javascript', 'json', 'python', 'typescript', 'yaml'];
const OTHER_FOLDERS = ['generic/secrets', 'problem-based-packs/insecure-transport'];
const LEFT_OUT = ['/packages/cdktf-infra/.gen', '*.map'];
const SOURCE = '/src';
const RULES = '/rules';

export function chosenRules(folders: readonly string[]): string[] {
  const security = folders.filter((folder) => folder.endsWith('/security') && LANGUAGES.includes(folder.split('/')[0]!));
  const without = LANGUAGES.find((language) => !security.some((folder) => folder.startsWith(`${language}/`)));
  if (without) throw new Error(`the pinned Semgrep rules have no security folder for ${without}`);
  const missing = OTHER_FOLDERS.find((folder) => !folders.includes(folder));
  if (missing) throw new Error(`the pinned Semgrep rules have no folder ${missing}`);
  return [...security, ...OTHER_FOLDERS].sort();
}

export interface ScanPlaces { image: string; tree: string; rules: string; folders: readonly string[]; user: string }

export function scanArgs({ image, tree, rules, folders, user }: ScanPlaces): string[] {
  return [
    '--network', 'none', '--cpus', '2', '--memory', '4g', '--user', user, '--env', 'HOME=/tmp', '--tmpfs', '/tmp',
    '--volume', `${tree}:${SOURCE}:ro`, '--volume', `${rules}:${RULES}:ro`, image,
    'semgrep', 'scan', '--metrics=off', '--disable-version-check', '--oss-only', '--json', '--verbose', '--no-git-ignore', '--jobs', '2', '--timeout', '0',
    ...LEFT_OUT.flatMap((pattern) => ['--exclude', pattern]),
    ...folders.flatMap((folder) => ['--config', `${RULES}/${folder}`]),
    SOURCE,
  ];
}

export function scanFailureSaid(failure: Error): string {
  return failure instanceof CommandFailed ? [failure.message, ...failure.tail].join('\n') : failure.message;
}

export interface Finding { rule: string; file: string; line: number; code: string; message: string }
export interface ScanRead { findings: Finding[]; scanned: number; unread: string[]; leftOut: string[] }

interface RawResult {
  check_id: string;
  path: string;
  start: { line: number };
  end: { line: number };
}
interface RawScan { results: RawResult[]; errors: { path?: string; message: string }[]; paths: { scanned: string[]; skipped: { path: string; reason: string }[] } }

const inRepository = (path: string): string => path.replace(`${SOURCE}/`, '');

const checksum = (code: string): string => createHash('sha256').update(code).digest('hex').slice(0, 16);

const matchedCode = (content: string, { start, end }: RawResult): string => content.split('\n').slice(start.line - 1, end.line).map((line) => line.trim()).join('\n');

export function ruleMessages(files: readonly string[]): Map<string, string> {
  const rules = files.flatMap((file) => (parse(file) as { rules: { id: string; message: string }[] }).rules);
  return new Map(rules.map(({ id, message }) => [id, message.replace(/\s+/g, ' ').trim()]));
}

function messageOf(rule: string, messages: ReadonlyMap<string, string>): string {
  const message = messages.get(rule);
  if (message === undefined) throw new Error(`Semgrep names a rule the pinned rules do not have: ${rule}`);
  return message;
}

const LEFT_OUT_BY_SEMGREP = ['semgrepignore_patterns_match', 'exceeded_size_limit'];
const onceEach = (paths: readonly string[]): string[] => [...new Set(paths)].sort();

export function readScan(output: string, contentOf: (file: string) => string, messages: ReadonlyMap<string, string>): ScanRead {
  const raw = JSON.parse(output) as RawScan;
  const failed = raw.errors.find((error) => !error.path);
  if (failed) throw new Error(`Semgrep could not run its rules: ${failed.message}`);
  if (raw.paths.scanned.length === 0) throw new Error('Semgrep read no file');
  const findings = new Map<string, Finding>();
  for (const result of raw.results) {
    const file = inRepository(result.path);
    const rule = result.check_id.split('.').at(-1)!;
    const finding = { rule, file, line: result.start.line, code: checksum(matchedCode(contentOf(file), result)), message: messageOf(rule, messages) };
    findings.set(`${rule} ${file}:${finding.line} ${finding.code}`, finding);
  }
  const failedOn = raw.paths.skipped.filter(({ reason }) => reason.startsWith('analysis_failed'));
  const leftOut = raw.paths.skipped.filter(({ reason }) => LEFT_OUT_BY_SEMGREP.includes(reason));
  return {
    findings: [...findings.values()],
    scanned: raw.paths.scanned.length,
    unread: onceEach([...raw.errors, ...failedOn].map((error) => inRepository(error.path!))),
    leftOut: onceEach(leftOut.map(({ path }) => dirname(inRepository(path)))),
  };
}

export interface Reviewed { rule: string; file: string; code: string; reason: string }

const FIELDS = ['rule', 'file', 'code', 'reason'] as const;
const FIELD_LINE = /^(rule|file|code|reason) = (".*")$/;

const keyOf = ({ rule, file, code }: Pick<Reviewed, 'rule' | 'file' | 'code'>): string => JSON.stringify([rule, file, code]);

export function readReviewed(written: string): Reviewed[] {
  const entries: { line: number; fields: Partial<Reviewed> }[] = [];
  written.split('\n').forEach((line, at) => {
    if (line.trim() === '') return;
    if (line === '[[Reviewed]]') { entries.push({ line: at + 1, fields: {} }); return; }
    const field = FIELD_LINE.exec(line);
    const entry = entries.at(-1);
    if (!field || !entry) throw new Error(`${REVIEWED_FILE} line ${at + 1}: ${JSON.stringify(line)} is not part of an entry`);
    entry.fields[field[1] as keyof Reviewed] = (JSON.parse(field[2]!) as string).trim();
  });
  const seen = new Set<string>();
  return entries.map(({ line, fields }) => {
    const missing = FIELDS.filter((name) => !fields[name]);
    if (missing.length > 0) throw new Error(`${REVIEWED_FILE} line ${line}: this entry has no ${missing.join(', ')}`);
    const entry = fields as Reviewed;
    if (seen.has(keyOf(entry))) throw new Error(`${REVIEWED_FILE} line ${line}: ${entry.rule} in ${entry.file} with this code is judged twice`);
    seen.add(keyOf(entry));
    return entry;
  });
}

export interface Judged { open: Finding[]; judged: number; gone: Reviewed[] }

export function judgeScan(findings: readonly Finding[], reviewed: readonly Reviewed[]): Judged {
  const safe = new Set(reviewed.map(keyOf));
  const found = new Set(findings.map(keyOf));
  const open = findings.filter((finding) => !safe.has(keyOf(finding)));
  return { open, judged: findings.length - open.length, gone: reviewed.filter((entry) => !found.has(keyOf(entry))) };
}

export function scanSaid({ open, judged, gone }: Judged, { scanned, unread, leftOut }: Omit<ScanRead, 'findings'>): string[] {
  const inOrder = [...open].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
  return [
    ...inOrder.map((finding) => `${finding.rule}  ${finding.file}:${finding.line}  (code ${finding.code})  ${finding.message}`),
    `${open.length} to judge, ${judged} judged safe in ${REVIEWED_FILE}, in ${scanned} files read`,
    ...(unread.length > 0 ? [`not read whole by Semgrep: ${unread.join(', ')}`] : []),
    ...(leftOut.length > 0 ? [`files left out in: ${leftOut.join(', ')}`] : []),
    ...gone.map((entry) => `in ${REVIEWED_FILE} but found no more, so remove it: ${entry.rule} in ${entry.file} (${entry.code})`),
  ];
}

export const CHART_VALUES: readonly string[] = [
  'instance.id=scanned', 'instance.ownerId=owner', 'instance.rootUrl=https://root.example.com', 'instance.rootPublicKeys=PEM', 'instance.registrationCode=code',
  'publicUrl=https://koala.example.com', 'storage.total=1Gi',
];

const TEMPLATE =/^# Source: [^/\n]+\/templates\/(\S+)$/m;

function withSteadySecrets(document: string, template: string): string {
  const parsed = parseDocument(document);
  const data = parsed.get('data');
  if (parsed.get('kind') !== 'Secret' || !isMap(data)) return document;
  for (const { key } of data.items) data.set(key, createHash('sha256').update(`${template} ${String(key)}`).digest('base64'));
  return parsed.toString();
}

export function chartFiles(rendered: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const document of rendered.split(/^---$/m)) {
    const template = TEMPLATE.exec(document)?.[1];
    if (!template) continue;
    files.set(template, `${files.get(template) ?? ''}---${withSteadySecrets(document, template)}`);
  }
  if (files.size === 0) throw new Error('the instance chart rendered nothing that names its template');
  return files;
}
