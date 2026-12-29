import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { apiPath } from '@koala/engine-core/url-path';
import { ProcessNotStarted, type Named, type ProcessResult, type Processes } from '@koala/engine-core/processes';
import { MACHINE_TREES, ScopeError, type MachineGitOp, type MachineGitResult } from '@koala/engine-core';
import { insideRoot } from './acp-session.js';
import { AS_MACHINE, confined, type Confined, type Reach } from './confinement.js';
import { present } from './file-present.js';
import { containedPath, readContained, removablePath } from './workspace-path.js';

async function ownTextUnlessGone(folder: string, file: string): Promise<string> {
  const at = path.join(folder, file);
  try {
    if ((await lstat(at)).isSymbolicLink()) return '';
    return await readContained(await containedPath(folder, at, file));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

const gitOver = (processes: Processes) => (args: string[], cwd: string, env: Named): Promise<ProcessResult> =>
  processes.run({ command: 'git', args, cwd, env }).catch((err: unknown) => {
    if (err instanceof ProcessNotStarted) return { code: 1, stdout: '', stderr: err.message };
    throw err;
  });

export interface MachineGitOptions {
  rootDir: string;
  backendUrl: string;
  token: string | (() => Promise<string>);
  confined?: Confined | undefined;
  remote?: ((repo: string) => string) | undefined;
}

const SENT = 'refs/koala/sent';
const WORKSPACE_NOW = 'refs/remotes/koala/workspace';
const CONFLICT_MARKER = /^(<{7}|>{7})( |$)/m;
const BY_MACHINE = ['-c', `user.name=${AS_MACHINE.name}`, '-c', `user.email=${AS_MACHINE.email}`];
const OWN_SETTINGS = '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n';

export const QUIET_REPOSITORY: Named = {
  GIT_CONFIG_COUNT: '3',
  GIT_CONFIG_KEY_0: 'maintenance.auto',
  GIT_CONFIG_VALUE_0: 'false',
  GIT_CONFIG_KEY_1: 'gc.auto',
  GIT_CONFIG_VALUE_1: '0',
  GIT_CONFIG_KEY_2: 'core.hooksPath',
  GIT_CONFIG_VALUE_2: '/dev/null',
};

function configured(env: Named, settings: Readonly<Record<string, string>>): Named {
  const count = Number(env['GIT_CONFIG_COUNT'] ?? '0');
  const added = Object.entries(settings).flatMap(([key, value], at): Array<[string, string]> => [[`GIT_CONFIG_KEY_${count + at}`, key], [`GIT_CONFIG_VALUE_${count + at}`, value]]);
  return { ...env, ...Object.fromEntries(added), GIT_CONFIG_COUNT: String(count + Object.keys(settings).length) };
}

export const remoteFor =(backendUrl: string, repo: string): string =>
  backendUrl.replace(/\/$/, '') + apiPath`/api/machines/git/${repo}.git`;

const unlessLinkedOut = async <T>(checked: Promise<T>): Promise<T | undefined> => {
  try {
    return await checked;
  } catch (err) {
    if (err instanceof ScopeError) return undefined;
    throw err;
  }
};

export function createMachineGit(options: MachineGitOptions): (op: MachineGitOp) => Promise<MachineGitResult> {
  const quiet: Named = { GIT_TERMINAL_PROMPT: '0', ...QUIET_REPOSITORY };
  return async (op) => {
    const sent = new Set<string>(typeof options.token === 'string' ? [options.token] : []);
    const signedIn = async (): Promise<Named> => {
      const token = typeof options.token === 'function' ? await options.token() : options.token;
      sent.add(token);
      return configured(env, { 'credential.helper': '', 'core.askPass': '', 'http.extraHeader': `Authorization: Bearer ${token}` });
    };
    const hidden = (text: string): string => [...sent].filter(Boolean).reduce((said, token) => said.replaceAll(token, '***'), text).trim();
    const relative = path.posix.join(MACHINE_TREES, op.folder);
    const folder = insideRoot(options.rootDir, relative);
    const outside: MachineGitResult = { ok: false, error: `${op.folder} is outside this machine's folder` };
    if (!folder) return outside;
    await mkdir(options.rootDir, { recursive: true });
    if (op.kind === 'remove') {
      if (folder === options.rootDir || !relative.startsWith(`${MACHINE_TREES}/`)) return { ok: false, error: `${op.folder} is not a folder Koala made` };
      const removable = await unlessLinkedOut(removablePath(options.rootDir, folder, op.folder));
      if (removable === undefined) return outside;
      await rm(removable, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      return { ok: true, path: relative, commit: '' };
    }
    if (await unlessLinkedOut(containedPath(options.rootDir, folder, op.folder)) === undefined) return outside;
    const remote = options.remote?.(op.repo) ?? remoteFor(options.backendUrl, op.repo);
    const settings = await mkdtemp(path.join(tmpdir(), 'koala-git-'));
    await writeFile(path.join(settings, 'config'), OWN_SETTINGS);
    const gitFolder = path.join(folder, '.git');
    const env: Named = { ...quiet, GIT_DIR: gitFolder, GIT_COMMON_DIR: gitFolder, GIT_WORK_TREE: folder };
    const reach: Reach = { workspace: folder, within: options.rootDir, keeps: path.isAbsolute(remote) ? [remote] : [], over: [{ from: path.join(settings, 'config'), at: path.join(gitFolder, 'config') }] };
    const confining = options.confined ?? confined;
    const git = gitOver(confining(reach));
    const answered = async (args: string[], accepted: readonly number[], what: string, with_: Named = env): Promise<ProcessResult> => {
      const ran = await git(args, folder, with_);
      if (!accepted.includes(ran.code)) throw new Error(`${what}: ${hidden(ran.stderr || ran.stdout)}`);
      return ran;
    };
    const must = async (args: string[], what: string, with_?: Named): Promise<string> => (await answered(args, [0], what, with_)).stdout.trim();
    const changed = async (what: string): Promise<boolean> => (await answered(['diff', '--cached', '--quiet'], [0, 1], what)).code === 1;

    const unmerged = async (): Promise<string[]> =>
      (await must(['diff', '--name-only', '--diff-filter=U'], 'could not list the files left in conflict')).split('\n').map((line) => line.trim()).filter(Boolean);
    const stillMarked = async (files: string[]): Promise<string[]> => {
      const marked: string[] = [];
      for (const file of files) {
        if (CONFLICT_MARKER.test(await ownTextUnlessGone(folder, file))) marked.push(file);
      }
      return marked;
    };
    const markersSince = async (base: string): Promise<string[]> => {
      if (!base) return [];
      const checked = await answered(['diff', '--cached', '--check', base], [0, 2], 'could not check the work for conflict markers');
      return [...new Set(checked.stdout.split('\n').filter((line) => line.includes('leftover conflict marker')).map((line) => line.split(':')[0]!))];
    };

    try {
      if (op.kind === 'checkout') {
        await mkdir(folder, { recursive: true });
        if (!(await present(gitFolder))) {
          const started = await gitOver(confining({ workspace: folder, within: options.rootDir }))(['init', '-q', '-b', 'koala-work'], folder, quiet);
          if (started.code !== 0) throw new Error(`could not start the folder: ${hidden(started.stderr || started.stdout)}`);
        }
        await must(['fetch', '-q', '--no-recurse-submodules', remote, `+refs/heads/${op.branch}:refs/remotes/koala/work`], `could not fetch ${op.branch}`, await signedIn());
        await must(['checkout', '-q', '-f', '-B', 'koala-work', 'refs/remotes/koala/work'], 'could not check it out');
        await must(['clean', '-q', '-fd'], 'could not clear what the last turn left');
        await must(['update-ref', SENT, 'HEAD'], 'could not note what the workspace has');
        return { ok: true, path: relative, commit: await must(['rev-parse', 'HEAD'], 'could not read the commit') };
      }

      if (op.kind === 'merge') {
        await must(['add', '-A'], 'could not stage the work');
        if (await changed('could not tell whether there is work to commit')) {
          await must([...BY_MACHINE, 'commit', '-q', '-m', 'Work so far, before the workspace is merged in'], 'could not commit the work');
        }
        await must(['fetch', '-q', '--no-recurse-submodules', remote, `+refs/heads/${op.branch}:${WORKSPACE_NOW}`], `could not fetch ${op.branch}`, await signedIn());
        const merged = await git([...BY_MACHINE, 'merge', '-q', '--no-edit', '-m', 'Merge what the workspace has now', WORKSPACE_NOW], folder, env);
        const conflicts = merged.code === 0 ? [] : await unmerged();
        if (merged.code !== 0 && conflicts.length === 0) throw new Error(`could not merge the workspace in: ${hidden(merged.stderr || merged.stdout)}`);
        return { ok: true, path: relative, commit: await must(['rev-parse', 'HEAD'], 'could not read the commit'), conflicts };
      }

      const still = op.keep ? [] : await stillMarked(await unmerged());
      if (still.length) return { ok: false, error: `these files still have conflicts to resolve: ${still.join(', ')}`, unresolved: still };
      await must(['add', '-A'], 'could not stage the work');
      const sent = (await answered(['rev-parse', '--verify', '-q', SENT], [0, 1], 'could not read what the workspace has')).stdout.trim();
      const marked = op.keep ? [] : await markersSince(sent);
      if (marked.length) return { ok: false, error: `these files still hold conflict markers: ${marked.join(', ')}`, unresolved: marked };
      const rewritten = sent !== '' && (await answered(['merge-base', '--is-ancestor', sent, 'HEAD'], [0, 1], 'could not tell whether the work was rewritten')).code === 1;
      if (rewritten) {
        const tree = await must(['write-tree'], 'could not read the work');
        const laid = await must([...BY_MACHINE, 'commit-tree', tree, '-p', sent, '-m', op.message], 'could not lay the work over what the workspace has');
        await must(['reset', '-q', '--soft', laid], 'could not lay the work over what the workspace has');
      } else if (await changed('could not tell whether there is work to commit')) {
        await must([...BY_MACHINE, 'commit', '-q', '-m', op.message], 'could not commit the work');
      }
      await must(['push', '-q', '--force', '--recurse-submodules=no', remote, `HEAD:refs/heads/${op.branch}`], `could not push ${op.branch}`, await signedIn());
      await must(['update-ref', SENT, 'HEAD'], 'could not note what the workspace has');
      return { ok: true, path: relative, commit: await must(['rev-parse', 'HEAD'], 'could not read the commit') };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    } finally {
      await rm(settings, { recursive: true, force: true });
    }
  };
}
