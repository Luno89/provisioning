import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CommandFailed } from '@koala/provision';
import { describe, expect, it } from 'vitest';
import { CHART_VALUES, chartFiles, chosenRules, judgeScan, readReviewed, REVIEWED_FILE, readScan as readWith, ruleMessages, scanArgs, scanFailureSaid, scanSaid, type Finding } from './code-scan.js';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

describe('which rules the scan runs', () => {
  const folders = [
    'javascript/express/security', 'javascript/express/best-practice', 'typescript/react/security', 'bash/lang/security', 'bash/lang/correctness', 'dockerfile/security',
    'yaml/kubernetes/security', 'python/lang/security', 'html/security', 'json/npm/security', 'generic/secrets', 'generic/secrets/gitleaks', 'generic/ci/security', 'go/lang/security',
    'problem-based-packs/insecure-transport', 'problem-based-packs/insecure-transport/js-node',
  ];

  it('takes every security folder of the languages Koala is written in, the secrets rules and the insecure transport pack, and nothing about style', () => {
    expect(chosenRules(folders)).toEqual([
      'bash/lang/security', 'dockerfile/security', 'generic/secrets', 'html/security', 'javascript/express/security', 'json/npm/security',
      'problem-based-packs/insecure-transport', 'python/lang/security', 'typescript/react/security', 'yaml/kubernetes/security',
    ]);
  });

  it('refuses a rules tree that lost one of them, naming it, rather than scanning with less', () => {
    expect(() => chosenRules(folders.filter((folder) => !folder.startsWith('python/')))).toThrow('the pinned Semgrep rules have no security folder for python');
    expect(() => chosenRules(folders.filter((folder) => folder !== 'generic/secrets'))).toThrow('the pinned Semgrep rules have no folder generic/secrets');
  });
});

describe('how Semgrep is run', () => {
  const args = scanArgs({ image: 'semgrep/semgrep:1@sha256:abc', tree: '/scratch/tree', rules: '/tools/rules', folders: ['html/security', 'generic/secrets'], user: '1000:1000' });

  it('runs in the pinned image as the person, with no network, both folders read-only, on two processors and four gigabytes', () => {
    const text = args.join(' ');
    expect(text).toMatch(/^--network none --cpus 2 --memory 4g --user 1000:1000 /);
    expect(text).toContain('--volume /scratch/tree:/src:ro --volume /tools/rules:/rules:ro');
    expect(args).toContain('semgrep/semgrep:1@sha256:abc');
  });

  it('asks Semgrep nothing of its own: no metrics, no version check, only the rules handed to it', () => {
    const asked = args.slice(args.indexOf('semgrep/semgrep:1@sha256:abc') + 1);
    expect(asked.slice(0, 2)).toEqual(['semgrep', 'scan']);
    for (const flag of ['--metrics=off', '--disable-version-check', '--oss-only', '--json']) expect(asked).toContain(flag);
    expect(asked.flatMap((arg, at) => (arg === '--config' ? [asked[at + 1]] : []))).toEqual(['/rules/html/security', '/rules/generic/secrets']);
    expect(asked.at(-1)).toBe('/src');
  });

  it('leaves out the generated provider bindings and source maps', () => {
    expect(args.flatMap((arg, at) => (arg === '--exclude' ? [args[at + 1]] : []))).toEqual(['/packages/cdktf-infra/.gen', '*.map']);
  });
});

describe('a scan that could not be made', () => {
  it('says the command that failed and the last lines it printed, so the reason is not lost', () => {
    const failed = new CommandFailed(['docker', 'run', 'semgrep'], { code: 125 }, ['docker: Cannot connect to the Docker daemon']);
    expect(scanFailureSaid(failed)).toBe('docker run semgrep exited with 125\ndocker: Cannot connect to the Docker daemon');
  });

  it('says any other failure as it is', () => {
    expect(scanFailureSaid(new Error('the pinned Semgrep rules have no folder generic/secrets'))).toBe('the pinned Semgrep rules have no folder generic/secrets');
  });
});

const result = (over: { rule?: string; file?: string; line?: number; end?: number; message?: string } = {}) => ({
  check_id: over.rule ?? 'rules.javascript.lang.security.audit.detect-redos',
  path: over.file ?? '/src/apps/a.ts',
  start: { line: over.line ?? 2, col: 1, offset: 0 },
  end: { line: over.end ?? over.line ?? 2, col: 9, offset: 9 },
  extra: { message: over.message ?? 'a slow pattern' },
});

const output = (over: Record<string, unknown> = {}): string => JSON.stringify({ results: [], errors: [], paths: { scanned: ['/src/apps/a.ts'], skipped: [] }, ...over });
const text = (): string => 'one\n  two(\n    three)\nfour\n';
const messages = new Map([['detect-redos', 'a slow pattern'], ['secrets-in-config-file', 'Secrets ($VALUE) should not be stored here']]);
const readScan = (raw: string, contentOf: (file: string) => string) => readWith(raw, contentOf, messages);

describe('what each rule says', () => {
  it('is read from the rules themselves, on one line', () => {
    const said = ruleMessages(['rules:\n- id: detect-redos\n  message: >-\n    a slow\n    pattern\n- id: other\n  message: "two\\n lines"\n', 'rules:\n- id: third\n  message: x\n']);
    expect([...said]).toEqual([['detect-redos', 'a slow pattern'], ['other', 'two lines'], ['third', 'x']]);
  });
});

describe('reading what Semgrep found', () => {
  it('names each finding by its rule, its file in the repository and its line, with the code it matched as a checksum that ignores where it stands', () => {
    const { findings } = readScan(output({ results: [result({ line: 2, end: 3 })] }), text);
    expect(findings).toEqual([{ rule: 'detect-redos', file: 'apps/a.ts', line: 2, code: sha('two(\nthree)'), message: 'a slow pattern' }]);
    const moved = readScan(output({ results: [result({ line: 3, end: 4 })] }), () => 'one\nnew\ntwo(\nthree)\n');
    expect(moved.findings[0]!.code).toBe(findings[0]!.code);
  });

  it('says one finding once, however many ways its rule matched the line', () => {
    expect(readScan(output({ results: [result(), result()] }), text).findings).toHaveLength(1);
  });

  it('never repeats a value a rule caught as a secret', () => {
    const { findings } = readScan(output({ results: [result({ rule: 'rules.yaml.kubernetes.security.secrets-in-config-file', message: 'Secrets (c3VwZXItc2VjcmV0) should not be stored here' })] }), text);
    expect(findings[0]!.message).toBe('Secrets ($VALUE) should not be stored here');
  });

  it('refuses a finding of a rule the pinned rules do not have', () => {
    expect(() => readScan(output({ results: [result({ rule: 'rules.x.unheard-of' })] }), text)).toThrow('Semgrep names a rule the pinned rules do not have: unheard-of');
  });

  it('names the folders Semgrep left out by itself, once each, but not what the scan leaves out on purpose', () => {
    const skipped = [
      { path: '/src/tests/lib', reason: 'semgrepignore_patterns_match' }, { path: '/src/tests/ship.ts', reason: 'semgrepignore_patterns_match' },
      { path: '/src/bin/helm', reason: 'exceeded_size_limit' }, { path: '/src/packages/cdktf-infra/.gen', reason: 'cli_exclude_flags_match' },
      { path: '/src/charts/x.yaml', reason: 'analysis_failed_parser_or_internal_error' },
    ];
    const read = readScan(output({ paths: { scanned: ['/src/apps/a.ts'], skipped } }), text);
    expect(read.leftOut).toEqual(['bin', 'tests']);
    expect(read.unread).toEqual(['charts/x.yaml']);
  });

  it('counts what it read and names every file it could not read whole, once, so nothing is passed over unsaid', () => {
    const read = readScan(output({ errors: [
      { type: 'Syntax error', level: 'warn', path: '/src/charts/x.yaml', message: 'cannot parse' },
      { type: ['PartialParsing', []], level: 'warn', path: '/src/charts/x.yaml', message: 'cannot parse' },
      { type: 'Timeout', level: 'warn', path: '/src/apps/b.ts', message: 'too slow' },
    ] }), text);
    expect(read.scanned).toBe(1);
    expect(read.unread).toEqual(['apps/b.ts', 'charts/x.yaml']);
  });

  it('refuses a run that failed at something other than a file, saying what', () => {
    expect(() => readScan(output({ errors: [{ type: 'Rule parse error', level: 'error', message: 'rule x is invalid' }] }), text)).toThrow('Semgrep could not run its rules: rule x is invalid');
  });

  it('refuses a run that read no file at all', () => {
    expect(() => readScan(output({ paths: { scanned: [], skipped: [] } }), text)).toThrow('Semgrep read no file');
  });
});

describe('the findings judged safe', () => {
  const entry = (over: Record<string, string> = {}): string => ['[[Reviewed]]', ...Object.entries({ rule: 'detect-redos', file: 'apps/a.ts', code: 'c0de', reason: 'its "input" is a constant', ...over }).map(([key, value]) => `${key} = ${JSON.stringify(value)}`)].join('\n');

  it('are read one entry at a time, each with its rule, file, code and why', () => {
    expect(readReviewed(`${entry()}\n\n${entry({ file: 'apps/b.ts' })}\n`)).toEqual([
      { rule: 'detect-redos', file: 'apps/a.ts', code: 'c0de', reason: 'its "input" is a constant' },
      { rule: 'detect-redos', file: 'apps/b.ts', code: 'c0de', reason: 'its "input" is a constant' },
    ]);
  });

  it('in this repository each say why, one by one', () => {
    const entries = readReviewed(readFileSync(resolve(import.meta.dirname, '..', '..', REVIEWED_FILE), 'utf8'));
    expect(entries.length).toBeGreaterThan(0);
  });

  it.each([
    ['an entry without its reason', entry({ reason: ' ' }), 'semgrep.toml line 1: this entry has no reason'],
    ['an entry for a whole rule', '[[Reviewed]]\nrule = "x"\nreason = "y"', 'semgrep.toml line 1: this entry has no file, code'],
    ['a line it does not know', `${entry()}\nskip = true`, 'semgrep.toml line 6: "skip = true" is not part of an entry'],
    ['a value before any entry', 'rule = "x"', 'semgrep.toml line 1: "rule = \\"x\\"" is not part of an entry'],
    ['the same finding judged twice', `${entry()}\n${entry()}`, 'semgrep.toml line 6: detect-redos in apps/a.ts with this code is judged twice'],
  ])('refuse %s', (_said, written, why) => {
    expect(() => readReviewed(written)).toThrow(why);
  });
});

const finding = (over: Partial<Finding> = {}): Finding => ({ rule: 'detect-redos', file: 'apps/a.ts', line: 2, code: 'c0de', message: 'a slow pattern', ...over });
const reviewed = { rule: 'detect-redos', file: 'apps/a.ts', code: 'c0de', reason: 'constant' };

describe('what is left to judge', () => {
  it('is every finding whose rule, file and code no entry names together, so changed code is asked about again', () => {
    const others = [finding({ rule: 'other' }), finding({ file: 'apps/b.ts' }), finding({ code: 'changed' })];
    expect(judgeScan([finding(), ...others], [reviewed])).toEqual({ open: others, judged: 1, gone: [] });
  });

  it('names an entry that matches nothing any more', () => {
    expect(judgeScan([], [reviewed]).gone).toEqual([reviewed]);
  });

  it('is said by rule, place, the code an entry would name and message, with what was judged, what was not read and which entries to remove', () => {
    const said = scanSaid({ open: [finding({ file: 'b.ts', line: 10 }), finding({ line: 9 }), finding({ line: 2 })], judged: 4, gone: [reviewed] }, { scanned: 12, unread: ['x.yaml'], leftOut: ['tests', 'vendor'] });
    expect(said).toEqual([
      'detect-redos  apps/a.ts:2  (code c0de)  a slow pattern',
      'detect-redos  apps/a.ts:9  (code c0de)  a slow pattern',
      'detect-redos  b.ts:10  (code c0de)  a slow pattern',
      '3 to judge, 4 judged safe in semgrep.toml, in 12 files read',
      'not read whole by Semgrep: x.yaml',
      'files left out in: tests, vendor',
      'in semgrep.toml but found no more, so remove it: detect-redos in apps/a.ts (c0de)',
    ]);
  });

  it('says so when nothing is left', () => {
    expect(scanSaid({ open: [], judged: 4, gone: [] }, { scanned: 12, unread: [], leftOut: [] })).toEqual(['0 to judge, 4 judged safe in semgrep.toml, in 12 files read']);
  });
});

describe('the instance chart as the scan reads it', () => {
  const rendered = (value: string): string => [
    '---', '# Source: instance/templates/app.yaml', 'kind: Service', '---', '# Source: instance/templates/secret-keys.yaml', 'apiVersion: v1', 'kind: Secret', 'metadata:', '  name: koala-keys', 'data:', `  SESSION_KEY: ${value}`,
    '---', '# Source: instance/templates/app.yaml', 'kind: Deployment', '',
  ].join('\n');

  it('is one file per template, holding all the template made', () => {
    const files = chartFiles(rendered('YWJj'));
    expect([...files.keys()]).toEqual(['app.yaml', 'secret-keys.yaml']);
    expect(files.get('app.yaml')).toContain('kind: Service');
    expect(files.get('app.yaml')).toContain('kind: Deployment');
  });

  it('is the same every time, though each rendering makes its secrets afresh, and none of them is in it', () => {
    const one = chartFiles(rendered('Zmlyc3Q='));
    expect(chartFiles(rendered('c2Vjb25k'))).toEqual(one);
    expect(one.get('secret-keys.yaml')).toContain('SESSION_KEY: ');
    expect(one.get('secret-keys.yaml')).toContain('name: koala-keys');
    expect(one.get('secret-keys.yaml')).not.toContain('Zmlyc3Q=');
  });

  it('is rendered with everything an instance has to be told', () => {
    const template = readFileSync(resolve(import.meta.dirname, '..', '..', 'charts', 'instance', 'templates', 'configmap-env.yaml'), 'utf8');
    const instance = [.../\$required := list ((?:"\w+" ?)+)/.exec(template)![1]!.matchAll(/"(\w+)"/g)].map(([, name]) => `instance.${name}`);
    expect(instance.length).toBeGreaterThan(0);
    expect(CHART_VALUES.map((value) => value.split('=')[0]).sort()).toEqual([...instance, 'publicUrl', 'storage.total'].sort());
  });

  it('refuses a rendering that names no template', () => {
    expect(() => chartFiles('kind: Service\n')).toThrow('the instance chart rendered nothing that names its template');
  });
});
