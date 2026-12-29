import fs from 'fs/promises';
import path from 'path';

import { clampDualBoundary, DEFAULT_COMPACTION_CONFIG } from '@koala/context-engine';
import { passedOn, PERSON_SESSION } from '@koala/engine-core/child-env';
import { execForModel } from '@koala/engine-core/model-exec';
import { confined, type Confined } from './confinement.js';
import { containedPath, holdsNoneHidden, notHidden, readContained, removablePath, writeContained } from './workspace-path.js';

const NO_EXIT = -1;

export const MAX_OUTPUT_CHARS = DEFAULT_COMPACTION_CONFIG.maxOutputChars;

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}

export interface RunCommandOptions {
  timeoutMs?: number | undefined;
  subPath?: string | undefined;
  maxOutputChars?: number | undefined;
  headRatio?: number | undefined;
  workspace?: string | undefined;
  confined?: Confined | undefined;
}

export function resolveInRoot(rootDir: string, relativePath: string): string {
  if (path.isAbsolute(relativePath)) {
    throw new Error(`Path ${JSON.stringify(relativePath)} must be relative to the device's root directory`);
  }
  const resolved = path.resolve(rootDir, relativePath);
  if (resolved !== rootDir && !resolved.startsWith(`${rootDir}${path.sep}`)) {
    throw new Error(`Path ${JSON.stringify(relativePath)} escapes the root directory`);
  }
  return resolved;
}

export interface LocalPlace {
  rootDir: string;
  hides: readonly string[];
}

const openable = async ({ rootDir, hides }: LocalPlace, relativePath: string): Promise<string> =>
  notHidden(await containedPath(rootDir, resolveInRoot(rootDir, relativePath), relativePath), relativePath, hides);

export async function runCommand(
  { rootDir, hides }: LocalPlace,
  command: string,
  timeoutMsOrOptions?: number | RunCommandOptions | undefined,
  subPath?: string,
): Promise<ExecResult> {
  const options: RunCommandOptions = typeof timeoutMsOrOptions === 'number'
    ? { timeoutMs: timeoutMsOrOptions, ...(subPath !== undefined ? { subPath } : {}) }
    : (timeoutMsOrOptions ?? (subPath !== undefined ? { subPath } : {}));

  const timeoutMs = options.timeoutMs ?? 0;
  const maxOutputChars = options.maxOutputChars ?? MAX_OUTPUT_CHARS;
  const headRatio = options.headRatio ?? DEFAULT_COMPACTION_CONFIG.outputHeadRatio;
  const targetSubPath = options.subPath ?? subPath;
  const clamped = (text: string): string => clampDualBoundary(text, { maxChars: maxOutputChars, headRatio });

  let cwd: string;
  let workspace: string;
  try {
    cwd = targetSubPath ? resolveInRoot(rootDir, targetSubPath) : rootDir;
    workspace = options.workspace ? resolveInRoot(rootDir, options.workspace) : cwd;
  } catch (err) {
    return { stdout: '', stderr: clamped((err as Error).message), exitCode: NO_EXIT, timedOut: false };
  }
  const ran = await execForModel(
    { streams: (options.confined ?? confined)({ workspace, within: rootDir, hides }), shell: ['/bin/sh', '-c'], cwd, env: passedOn(PERSON_SESSION) },
    { command, ...(timeoutMs > 0 ? { timeoutMs } : {}) },
  );
  return {
    stdout: clamped(ran.stdout),
    stderr: clamped(ran.stderr),
    exitCode: ran.stopped ? NO_EXIT : ran.exitCode,
    timedOut: ran.stopped === 'timeout',
  };
}

export async function readLocalFile(place: LocalPlace, relativePath: string): Promise<{ content: string } | { error: string }> {
  try {
    const target = await openable(place, relativePath);
    return { content: await readContained(target) };
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export async function writeLocalFile(place: LocalPlace, relativePath: string, content: string | Buffer): Promise<{ error: string } | undefined> {
  try {
    const target = await openable(place, relativePath);
    await writeContained(target, content);
    return undefined;
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export interface LocalDirEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
}

export async function listLocalDir(place: LocalPlace, relativePath: string): Promise<{ entries: LocalDirEntry[] } | { error: string }> {
  try {
    const target = await openable(place, relativePath);
    const items = await fs.readdir(target, { withFileTypes: true });
    const entries = items
      .filter((i) => i.name !== '.git')
      .map((i) => ({
        name: i.name,
        path: relativePath ? `${relativePath}/${i.name}` : i.name,
        type: i.isDirectory() ? 'dir' as const : 'file' as const,
      }));
    return { entries };
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export async function deleteLocalFile({ rootDir, hides }: LocalPlace, relativePath: string): Promise<{ error: string } | undefined> {
  try {
    const target = holdsNoneHidden(await removablePath(rootDir, resolveInRoot(rootDir, relativePath), relativePath), relativePath, hides);
    await fs.unlink(target);
    return undefined;
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
