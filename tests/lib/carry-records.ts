import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { ProcessNotStarted, succeeded } from '@koala/engine-core/processes';
import { bytes } from '@koala/provision';
import { projectFolderName, transcriptsOf } from '../alignment/transcripts.js';
import { brokenPart, branchFor, joined, kindOf, MANIFEST, manifestFrom, overLimit, partsOf, treeLines, withoutFailureWords, type Archive, type Kind, type Manifest } from './carry.js';
import { locked } from './file-lock.js';
import { here } from './processes.js';

type Say = (line: string) => void;

const RECORDS = 'koala-records.tar.zst';
const NOTES = 'claude-notes.tar.zst';
const GATES = 'koala-gates';
const PROOFS = 'koala-coupling';
const NOTES_FLAG = '--with-claude-notes';
const PACKED_BY = 'zstd -T0 -15 --long=27';

const ran = async (command: string, ...args: string[]): Promise<string> => (await succeeded(here, { command, args })).trim();
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const claudeProject = (claude: string, common: string): string => join(claude, 'projects', projectFolderName(dirname(common)));

function filesUnder(root: string, folder: string): string[] {
  if (!existsSync(join(root, folder))) return [];
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(root, join(folder, entry.name)) : [join(folder, entry.name)]));
}

async function zstdHere(): Promise<void> {
  try {
    await ran('zstd', '--version');
  } catch (err) {
    if (err instanceof ProcessNotStarted) throw new Error('zstd is not installed, and the records are carried only in its format: install the zstd package', { cause: err });
    throw err;
  }
}

async function inOwnFolder<T>(root: string, work: (common: string, folder: string) => Promise<T>): Promise<T> {
  const common = await ran('git', '-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  return locked(join(common, 'koala-carry.lock'), 'the records being packed or unpacked', async () => {
    const folder = join(common, 'koala-carry');
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder);
    try {
      return await work(common, folder);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
}

function stageGates(common: string, stage: string, files: readonly string[]): void {
  for (const file of files) {
    const [from, to] = [join(common, file), join(stage, file)];
    cpSync(from, to, { preserveTimestamps: true });
    if (kindOf(file) === 'gate record') writeFileSync(to, withoutFailureWords(readFileSync(to, 'utf8')));
  }
}

function stageNotes(claude: string, common: string, stage: string): string[] {
  const memory = join(claudeProject(claude, common), 'memory');
  if (existsSync(memory)) cpSync(memory, join(stage, 'claude-notes', 'memory'), { recursive: true, preserveTimestamps: true });
  for (const session of new Set(transcriptsOf(join(claude, 'projects'), dirname(common)).map((one) => one.session))) {
    const drafts = join(claude, 'plans', `${session}-drafts`);
    if (existsSync(drafts)) cpSync(drafts, join(stage, 'claude-notes', 'plans', basename(drafts)), { recursive: true, preserveTimestamps: true });
  }
  const notes = filesUnder(stage, 'claude-notes');
  if (notes.length === 0) throw new Error(`${NOTES_FLAG} was asked, and ${claude} holds no memory notes or plan drafts for this project`);
  return notes;
}

function cutInParts(folder: string, name: string): Archive {
  const file = join(folder, name);
  const from = openSync(file, 'r');
  try {
    return { name, parts: partsOf(name, statSync(file).size).map((part) => {
      const data = Buffer.alloc(part.size);
      for (let read = 0; read < part.size;) {
        const got = readSync(from, data, read, part.size - read, part.from + read);
        if (got === 0) throw new Error(`${file} ended before its part ${part.name} did`);
        read += got;
      }
      writeFileSync(join(folder, part.name), data);
      return { name: part.name, size: part.size, sha256: sha256(data) };
    }) };
  } finally {
    closeSync(from);
  }
}

const readmeOf = (branch: string, commit: string): string => `# Koala's records, carried between computers

Not code: what git does not keep of a checkout at ${commit}. From a checkout on the other computer:

    npm run carry:unpack -- ${branch}

Delete this branch once it is unpacked there.
`;

export async function packRecords(root: string, { date, notesOf, say }: { date: string; notesOf?: string; say: Say }): Promise<string> {
  await zstdHere();
  return inOwnFolder(root, async (common, folder) => {
    const stage = join(folder, 'stage');
    const found = [...filesUnder(common, PROOFS), ...filesUnder(common, GATES)];
    const carried = found.filter((file) => kindOf(file) !== undefined);
    const leftOut = found.filter((file) => kindOf(file) === undefined);
    const proofs = carried.filter((file) => file.startsWith(`${PROOFS}/`));
    const gates = carried.filter((file) => file.startsWith(`${GATES}/`));
    if (carried.length === 0) throw new Error(`${common} holds no kept proofs, test times or ship records to carry`);
    mkdirSync(stage);
    stageGates(common, stage, gates);

    const pack = async (name: string, what: string, lists: ReadonlyArray<{ from: string; files: readonly string[] }>): Promise<Archive> => {
      const args = lists.filter(({ files }) => files.length > 0).flatMap(({ from, files }, index) => {
        const list = join(folder, `${name}.${index}.list`);
        writeFileSync(list, files.map((file) => `${file}\n`).join(''));
        return ['-C', from, '-T', list];
      });
      await ran('tar', '-cf', join(folder, name), `--use-compress-program=${PACKED_BY}`, '--owner=0', '--group=0', '--verbatim-files-from', ...args);
      const archive = cutInParts(folder, name);
      say(`${what}, packed into ${bytes(statSync(join(folder, name)).size)}: ${archive.parts.map((part) => `${part.name} (${bytes(part.size)})`).join(', ')}`);
      return archive;
    };
    const sized = (from: string, files: readonly string[]): string => `${files.length} files, ${bytes(files.reduce((sum, file) => sum + (statSync(join(from, file), { throwIfNoEntry: false })?.size ?? 0), 0))}`;

    const archives = [await pack(RECORDS, `kept proofs (${sized(common, proofs)}) and test times and ship records (${sized(stage, gates)})`, [{ from: common, files: proofs }, { from: stage, files: gates }])];
    if (notesOf !== undefined) {
      const notes = stageNotes(notesOf, common, stage);
      archives.push(await pack(NOTES, `Claude's memory notes and plan drafts (${sized(stage, notes)})`, [{ from: stage, files: notes }]));
    }
    say('left behind: what failed steps printed, since it could hold anything');
    if (leftOut.length > 0) say(`left behind, not a record this carries: ${leftOut.join(', ')}`);

    const git = (...args: string[]): Promise<string> => ran('git', '-C', root, ...args);
    const commit = await git('rev-parse', 'HEAD');
    const branch = branchFor(date, (await git('for-each-ref', '--format=%(refname:short)', 'refs/heads/carry')).split('\n'));
    writeFileSync(join(folder, 'README.md'), readmeOf(branch, commit));
    writeFileSync(join(folder, MANIFEST), `${JSON.stringify({ commit, archives } satisfies Manifest, null, 2)}\n`);
    const names = ['README.md', ...archives.flatMap((archive) => archive.parts.map((part) => part.name)), MANIFEST];
    const over = overLimit(names.map((name) => ({ name, size: statSync(join(folder, name)).size })));
    if (over) throw new Error(over);
    const files: Array<{ name: string; blob: string }> = [];
    for (const name of names) files.push({ name, blob: await git('hash-object', '-w', '--no-filters', join(folder, name)) });
    const tree = (await succeeded(here, { command: 'git', args: ['-C', root, 'mktree'], input: treeLines(files) })).trim();
    await git('branch', branch, await git('commit-tree', tree, '-m', `Koala's records carried from the checkout at ${commit.slice(0, 12)}`));
    say(`made the branch ${branch} here and pushed nothing. To send it:\n\n    git push origin ${branch}\n`);
    return branch;
  });
}

async function commitOf(root: string, branch: string): Promise<{ commit: string; local: boolean }> {
  const ref = async (name: string): Promise<string> => (await here.run({ command: 'git', args: ['-C', root, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`] })).stdout.trim();
  const own = await ref(`refs/heads/${branch}`);
  if (own) return { commit: own, local: true };
  const fetched = `refs/remotes/origin/${branch}`;
  await ran('git', '-C', root, 'fetch', '--no-tags', 'origin', `+refs/heads/${branch}:${fetched}`);
  return { commit: await ran('git', '-C', root, 'rev-parse', '--verify', `${fetched}^{commit}`), local: false };
}

function putIn(place: string, brought: string, kind: Kind): 'brought' | 'joined' | 'already here' | { refused: string } {
  if (!existsSync(place)) {
    mkdirSync(dirname(place), { recursive: true });
    if (kind === 'note') cpSync(brought, place, { preserveTimestamps: true });
    else renameSync(brought, place);
    return 'brought';
  }
  const answer = joined(kind, readFileSync(place, 'utf8'), readFileSync(brought, 'utf8'));
  if ('refused' in answer) return answer;
  if ('keep' in answer) return 'already here';
  const at = new Date(Math.max(statSync(place).mtimeMs, statSync(brought).mtimeMs));
  writeFileSync(brought, answer.write);
  utimesSync(brought, at, at);
  renameSync(brought, place);
  return 'joined';
}

export async function unpackRecords(root: string, branch: string, { claude, say }: { claude: string; say: Say }): Promise<void> {
  await zstdHere();
  await inOwnFolder(root, async (common, folder) => {
    const { commit, local } = await commitOf(root, branch);
    const [came, out] = [join(folder, 'came'), join(folder, 'out')];
    for (const made of [came, out]) mkdirSync(made);
    if (!(await ran('git', '-C', root, 'ls-tree', '--name-only', commit)).split('\n').includes(MANIFEST)) throw new Error(`${branch} holds no ${MANIFEST}, so npm run carry:pack did not make it and nothing says what it should hold`);
    await ran('git', '-C', root, 'archive', '--format=tar', '-o', join(folder, 'came.tar'), commit);
    await ran('tar', '-xf', join(folder, 'came.tar'), '-C', came);
    const manifest = manifestFrom(readFileSync(join(came, MANIFEST), 'utf8'));
    const broken = brokenPart(manifest, new Map(readdirSync(came).map((name) => [name, sha256(readFileSync(join(came, name)))])));
    if (broken) throw new Error(`${branch} did not come whole, so nothing was unpacked: ${broken}`);
    for (const archive of manifest.archives) {
      const whole = join(folder, basename(archive.name));
      for (const part of archive.parts) appendFileSync(whole, readFileSync(join(came, part.name)));
      await ran('tar', '--zstd', '-xf', whole, '-C', out);
    }

    const files = filesUnder(out, '').map((path) => ({ path, kind: kindOf(path) }));
    const strange = files.filter(({ kind }) => kind === undefined);
    if (strange.length > 0) throw new Error(`${branch} carries what is no record this knows how to join, so nothing was unpacked: ${strange.map(({ path }) => path).join(', ')}`);
    const placeOf = (path: string, kind: Kind): string => {
      if (kind !== 'note') return join(common, path);
      const note = path.slice('claude-notes/'.length);
      return note.startsWith('memory/') ? join(claudeProject(claude, common), note) : join(claude, note);
    };
    const counts = new Map<Kind, Map<string, number>>();
    const refused: string[] = [];
    const listsLast = [...files.filter(({ kind }) => kind !== 'keep list'), ...files.filter(({ kind }) => kind === 'keep list')];
    for (const { path, kind } of listsLast as Array<{ path: string; kind: Kind }>) {
      const how = putIn(placeOf(path, kind), join(out, path), kind);
      const word = typeof how === 'string' ? how : 'left as it is here';
      if (typeof how !== 'string') refused.push(`${path}: ${how.refused}`);
      const ofKind = counts.get(kind) ?? new Map<string, number>();
      counts.set(kind, ofKind.set(word, (ofKind.get(word) ?? 0) + 1));
    }
    say(`unpacked ${branch}, packed at ${manifest.commit.slice(0, 12)}, into ${common}`);
    for (const [kind, words] of counts) say(`  ${kind}: ${[...words].map(([word, count]) => `${count} ${word}`).join(', ')}`);
    if (refused.length > 0) say(`not joined, and left as they are here:\n${refused.map((one) => `  ${one}`).join('\n')}`);
    say(`the branch has done its work and can be deleted:\n\n    git push origin --delete ${branch}${local ? `\n    git branch -D ${branch}` : ''}\n`);
  });
}

const USAGE = `usage: npm run carry:pack [-- ${NOTES_FLAG}]\n       npm run carry:unpack -- <branch>`;

async function main([what, ...args]: string[]): Promise<void> {
  const claude = join(homedir(), '.claude');
  const say = (line: string): void => { console.log(line); };
  if (what === 'pack' && args.every((arg) => arg === NOTES_FLAG)) await packRecords(process.cwd(), { date: new Date().toLocaleDateString('sv-SE'), ...(args.length > 0 ? { notesOf: claude } : {}), say });
  else if (what === 'unpack' && args.length === 1 && !args[0]!.startsWith('-')) await unpackRecords(process.cwd(), args[0]!, { claude, say });
  else throw new Error(USAGE);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
