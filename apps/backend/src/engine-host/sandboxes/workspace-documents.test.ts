import { describe, expect, it, beforeEach } from 'vitest';
import { statSync, writeFileSync } from 'node:fs';
import type { KubeResult, KubeRunner, KubeStreamer } from './kube.js';
import {
  applyDropScript, bringScript, catchUpScript, CONFLICTED, createWorkspaceDocuments, keepBranchScript, prepareScript, reconcileScript,
  restoreScript, takeBranchScript, type DocumentRepos,
} from './workspace-documents.js';

const SET_ASIDE = 'a'.repeat(40);
const done = (stdout = '', stderr = ''): KubeResult => ({ stdout, stderr, exitCode: 0 });
const failed = (exitCode: number, stderr: string): KubeResult => ({ stdout: '', stderr, exitCode });

let running: boolean;
let historyThere: boolean;
let answers: Map<string, KubeResult[]>;
let ran: Array<{ script: string; params: string[] }>;
let received: number | undefined;
let bundled: KubeResult & { stderr: string };
let sent: { branches: string[]; pulled: string[]; pushes: number; rejectFirst: string | undefined };
let saved: Set<string>;
let documents: ReturnType<typeof createWorkspaceDocuments>;

const scriptOf = (args: string[]): { script: string; params: string[] } => {
  const at = args.indexOf('-c');
  return { script: args[at + 1]!, params: args.slice(at + 3) };
};

const kube: KubeRunner = async (args) => {
  if (args[0] === 'get') return running ? done('Running') : failed(1, 'pods "workspace" not found');
  if (args.includes('test')) return historyThere ? done() : failed(1, '');
  const call = scriptOf(args);
  ran.push(call);
  const queued = answers.get(call.script);
  return queued?.shift() ?? done();
};

const stream: KubeStreamer = {
  toFile: async (_args, destination) => {
    writeFileSync(destination, 'bundle');
    return { exitCode: bundled.exitCode, stderr: bundled.stderr };
  },
  fromFile: async (_args, source) => done(String(received ?? statSync(source).size)),
};

const bundleAt = (bundle: string): true => {
  writeFileSync(bundle, 'the bundle');
  return true;
};

const repos: DocumentRepos = {
  push: async ({ repo }) => {
    sent.pushes += 1;
    if (sent.rejectFirst && sent.pushes === 1) throw new Error(sent.rejectFirst);
    return { owner: 'koala-bo', repo, commit: `pushed-${sent.pushes}` };
  },
  pull: async ({ repo, bundle }) => (saved.has(repo) ? bundleAt(bundle) : false),
  merge: async () => 'merged',
  pushBranch: async ({ branch }) => { sent.branches.push(branch); return branch; },
  pullBranch: async ({ branch, bundle }) => {
    sent.pulled.push(branch);
    return branch === 'unsent' ? false : bundleAt(bundle);
  },
  deleteBranch: async () => undefined,
};

const answering = (script: string, ...results: KubeResult[]): void => { answers.set(script, results); };

const folder = { ownerId: 'bo', workspaceRunId: 'run-1', repo: 'notes', folder: '/work/notes', branch: 'machine-1' };
const where = { ownerId: 'bo', workspaceRunId: 'run-1', path: '/work/notes', repo: 'notes' };

beforeEach(() => {
  running = true;
  historyThere = false;
  answers = new Map();
  ran = [];
  received = undefined;
  bundled = done('', 'abc123');
  sent = { branches: [], pulled: [], pushes: 0, rejectFirst: undefined };
  saved = new Set(['notes', 'templates']);
  documents = createWorkspaceDocuments({ kube, stream, repos });
});

describe('bringing a machine\'s work or a drop into a workspace', () => {
  it('merges the machine\'s branch into the folder and says the commit, what it set aside and that it merged', async () => {
    answering(takeBranchScript, done('c0ffee\n', `${SET_ASIDE}\nmerged\n`));
    expect(await documents.takeBranch(folder)).toEqual({ brought: true, commit: 'c0ffee', set: SET_ASIDE, merged: true });
    expect(ran).toEqual([{ script: takeBranchScript, params: ['/work/notes', 'machine-1', 'Merge the machine\'s work'] }]);
  });

  it('names the files that conflict when the workspace moved on while the machine worked', async () => {
    answering(takeBranchScript, failed(CONFLICTED, 'conflicts: a.md  b.md\n'));
    expect(await documents.takeBranch(folder)).toEqual({ brought: false, why: 'the workspace moved on while the machine worked, and these files conflict: a.md, b.md', conflicts: ['a.md', 'b.md'] });
  });

  it('applies a drop with its own message, and says why when the folder would not take it', async () => {
    answering(applyDropScript, done('d00d\n'), failed(1, 'fatal: not a git repository\n'));
    expect(await documents.applyDrop({ ...folder, message: 'Drop the designs' })).toEqual({ brought: true, commit: 'd00d' });
    expect(ran[0]?.params).toEqual(['/work/notes', 'machine-1', 'Drop the designs']);
    expect(await documents.applyDrop({ ...folder, message: 'Drop the designs' })).toEqual({ brought: false, why: 'fatal: not a git repository' });
  });

  it('brings nothing into a workspace that is not running, or from a branch never sent', async () => {
    running = false;
    expect(await documents.takeBranch(folder)).toEqual({ brought: false, why: 'the workspace is not running' });
    running = true;
    expect(await documents.takeBranch({ ...folder, branch: 'unsent' })).toEqual({ brought: false, why: 'the machine has not sent unsent' });
    expect(ran).toEqual([]);
  });

  it('fails when the workspace received less than the whole branch, and on a host that cannot bring branches', async () => {
    received = 3;
    await expect(documents.takeBranch(folder)).rejects.toThrow(/could not send the machine's work into the workspace: it received 3 of its \d+ bytes/);
    const { pullBranch: _pull, ...noBranches } = repos;
    await expect(createWorkspaceDocuments({ kube, stream, repos: noBranches }).applyDrop({ ...folder, message: 'x' })).rejects.toThrow('this host cannot bring the drop\'s work into a workspace');
  });
});

describe('sending a workspace\'s folder to a machine, and keeping what a machine sent', () => {
  it('sends the folder on its branch and says the commit it sent', async () => {
    expect(await documents.sendBranch({ ...folder, message: 'Work so far', describe: 'notes' })).toEqual({ commit: 'abc123' });
    expect(sent.branches).toEqual(['machine-1']);
    expect(ran).toEqual([]);
  });

  it('sends nothing from a workspace that is not running or whose folder could not be bundled', async () => {
    bundled = failed(128, 'fatal: not a git repository');
    await expect(documents.sendBranch({ ...folder, message: 'm', describe: 'd' })).rejects.toThrow('could not bundle /work/notes: fatal: not a git repository');
    running = false;
    await expect(documents.sendBranch({ ...folder, message: 'm', describe: 'd' })).rejects.toThrow('the workspace is not running');
    expect(sent.branches).toEqual([]);
  });

  it('keeps a machine\'s branch beside the folder, and says why when it could not', async () => {
    answering(keepBranchScript, done('beef\n'), failed(1, 'fatal: bad object'));
    expect(await documents.keepBranch(folder)).toEqual({ kept: true, commit: 'beef' });
    expect(await documents.keepBranch(folder)).toEqual({ kept: false, why: 'fatal: bad object' });
    expect(await documents.keepBranch({ ...folder, branch: 'unsent' })).toEqual({ kept: false, why: 'the machine has not sent unsent' });
    running = false;
    expect(await documents.keepBranch(folder)).toEqual({ kept: false, why: 'the workspace is not running' });
    expect(ran.map((call) => call.params)).toEqual([['/work/notes', 'machine-1'], ['/work/notes', 'machine-1']]);
  });
});

describe('saving a workspace\'s documents', () => {
  const asking = { ...where, describe: 'Notes' };

  it('commits the folder and pushes it, saying where it went', async () => {
    expect(await documents.save({ ...asking, commitAs: 'Save notes' })).toEqual({ saved: true, owner: 'koala-bo', repo: 'notes', commit: 'pushed-1' });
    expect(ran).toEqual([{ script: prepareScript(true), params: ['/work/notes', 'Save notes'] }]);
  });

  it('merges what was saved meanwhile when the push is refused as behind, and pushes again', async () => {
    sent.rejectFirst = '! [rejected] main -> main (fetch first)';
    expect(await documents.save(asking)).toEqual({ saved: true, owner: 'koala-bo', repo: 'notes', commit: 'pushed-2' });
    expect(ran.map((call) => call.script)).toEqual([prepareScript(false), reconcileScript]);
  });

  it('says why when what was saved meanwhile cannot be merged, and fails on any other refusal', async () => {
    sent.rejectFirst = '! [rejected] main -> main (non-fast-forward)';
    answering(reconcileScript, failed(1, 'CONFLICT (content): Merge conflict in a.md'));
    await expect(documents.save(asking)).rejects.toThrow('notes could not be saved: CONFLICT (content): Merge conflict in a.md');
    sent = { ...sent, pushes: 0, rejectFirst: 'the repository is gone' };
    await expect(documents.save(asking)).rejects.toThrow('the repository is gone');
  });

  it('saves nothing for a folder that is not there or has nothing committed', async () => {
    answering(prepareScript(false), failed(3, ''), failed(4, ''));
    expect(await documents.save(asking)).toEqual({ saved: false, empty: true, why: '/work/notes does not exist in the workspace' });
    expect(await documents.save(asking)).toEqual({ saved: false, empty: true, why: '/work/notes has nothing committed' });
    expect(sent.pushes).toBe(0);
  });
});

describe('restoring, catching up and bringing documents', () => {
  it('restores what was saved into a folder without history, and nothing into one that has it or from nothing saved', async () => {
    expect(await documents.restore(where)).toEqual({ restored: true });
    expect(ran).toEqual([{ script: restoreScript, params: ['/work/notes'] }]);
    saved.clear();
    expect(await documents.restore(where)).toEqual({ restored: false, why: 'nothing has been saved to notes yet' });
    historyThere = true;
    expect(await documents.restore(where)).toEqual({ restored: false, why: '/work/notes already has its history' });
  });

  it('brings a branch of what was saved into the folder, and fails with why', async () => {
    await documents.catchUp({ ...where, branch: 'main' });
    expect(ran).toEqual([{ script: catchUpScript, params: ['/work/notes', 'main'] }]);
    answering(catchUpScript, failed(1, 'fatal: couldn\'t find remote ref main'));
    await expect(documents.catchUp({ ...where, branch: 'main' })).rejects.toThrow('could not bring main of notes into /work/notes: fatal: couldn\'t find remote ref main');
    saved.clear();
    await expect(documents.catchUp({ ...where, branch: 'main' })).rejects.toThrow('nothing has been saved to notes');
  });

  it('brings another repository\'s files into the folder and lists them', async () => {
    answering(bringScript, done('a.md\nb.md\n'));
    expect(await documents.bring({ ...where, from: 'templates' })).toEqual({ brought: ['a.md', 'b.md'] });
    expect(await documents.bring({ ...where, from: 'nowhere' })).toEqual({ brought: false, why: 'nothing has been saved to nowhere' });
    expect(ran.map((call) => call.script)).toEqual([bringScript]);
  });
});
