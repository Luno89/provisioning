import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeOf, lineOfRange, linesOverridesReach, newestBefore, overridesTaking, updatePlan, withoutLockedCopies, type LockedCopy, type Lockfile } from '../tests/lib/deps-update.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
const { before, named } = beforeOf(process.argv.slice(2), new Date());
const day = before.toISOString().slice(0, 10);

interface Manifest { name?: string; overrides?: Record<string, string>; [field: string]: unknown }

const npm = (args: string[]): string => {
  const ran = spawnSync('npm', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 16 * 1024 * 1024 });
  if (ran.status !== 0) throw new Error(`npm ${args.join(' ')} ended with ${ran.status}`);
  return ran.stdout;
};

const escapesItsText = (folder: string): boolean => {
  const text = readFileSync(join(REPO, folder, 'package.json'), 'utf8');
  return /\\u[0-9a-fA-F]{4}/.test(text) && !/[\u007f-\uffff]/.test(text);
};

const asWritten = (manifest: Manifest, folder: string): string => {
  const text = JSON.stringify(manifest, null, 2);
  return `${escapesItsText(folder) ? text.replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`) : text}\n`;
};

const manifestAt = (folder: string): Manifest => JSON.parse(readFileSync(join(REPO, folder, 'package.json'), 'utf8')) as Manifest;

const WORKSPACES = ['.', ...((manifestAt('.').workspaces as string[] | undefined) ?? []).flatMap((pattern) => {
  const parent = pattern.replace(/\/\*$/, '');
  return readdirSync(join(REPO, parent)).map((child) => `${parent}/${child}`).filter((folder) => existsSync(join(REPO, folder, 'package.json')));
})];

const LOCK = join(REPO, 'package-lock.json');

const lockfile = (): Lockfile => JSON.parse(readFileSync(LOCK, 'utf8')) as Lockfile;

function lockedCopies(name: string): LockedCopy[] {
  return Object.entries(lockfile().packages ?? {})
    .filter(([path, entry]) => path.endsWith(`node_modules/${name}`) && entry.version)
    .map(([, entry]) => ({ version: entry.version!, bundled: entry.inBundle === true }));
}

function newestOf(name: string, line: string, times: Record<string, string>): { version: string; publishedAt: string } {
  const newest = newestBefore(times, line, before);
  if (!newest) throw new Error(`${name} has no ${line}.x release published before ${day}`);
  return newest;
}

function take(name: string): boolean {
  const times = JSON.parse(npm(['view', name, 'time', '--json'])) as Record<string, string>;
  const declaring = WORKSPACES.filter((folder) => DEPENDENCY_FIELDS.some((field) => (manifestAt(folder)[field] as Record<string, string> | undefined)?.[name]));
  if (declaring.length > 0) {
    for (const folder of declaring) {
      const manifest = manifestAt(folder);
      const field = DEPENDENCY_FIELDS.find((one) => (manifest[one] as Record<string, string> | undefined)?.[name])!;
      const range = (manifest[field] as Record<string, string>)[name]!;
      const prefix = /^[\^~]/.test(range) ? range[0] : '';
      const newest = newestOf(name, lineOfRange(range), times);
      (manifest[field] as Record<string, string>)[name] = `${prefix}${newest.version}`;
      writeFileSync(join(REPO, folder, 'package.json'), asWritten(manifest, folder));
      console.log(`${folder === '.' ? 'the root' : folder}: ${name} ${range} → ${prefix}${newest.version} (published ${newest.publishedAt.slice(0, 10)})`);
    }
    return true;
  }
  const lines = linesOverridesReach(lockedCopies(name));
  if (lines.length === 0) throw new Error(`${name} is in no workspace and has no copy in package-lock.json that an override reaches`);
  const taken = lines.map((line) => ({ line, ...newestOf(name, line, times) }));
  const root = manifestAt('.');
  root.overrides = overridesTaking(root.overrides ?? {}, name, taken);
  writeFileSync(join(REPO, 'package.json'), asWritten(root, '.'));
  for (const { line, version, publishedAt } of taken) console.log(`the root's overrides: ${name}@^${line} → ~${version} (published ${publishedAt.slice(0, 10)}), since no workspace names it`);
  return false;
}

console.log(`taking releases published before ${day}`);
const declared = new Set(named.filter((name) => take(name)));
const plan = updatePlan(named, declared, before);
if (plan.forget.length > 0) writeFileSync(LOCK, `${JSON.stringify(withoutLockedCopies(lockfile(), plan.forget), null, 2)}\n`);
for (const run of plan.runs) npm(run);
npm(['ls', '--all']);
for (const script of plan.builds) {
  const out = mkdtempSync(join(tmpdir(), 'deps-update-build-'));
  try {
    const built = spawnSync(process.execPath, [join(REPO, script), out], { cwd: REPO, stdio: ['ignore', 'ignore', 'inherit'] });
    if (built.status !== 0) throw new Error(`${script} does not build from the updated lockfile: it ended with ${built.status}`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
console.log('done: review `git diff package.json package-lock.json`, then run the unit suites');
