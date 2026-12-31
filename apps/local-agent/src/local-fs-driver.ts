import fs from 'fs/promises';
import path from 'path';
import { passedOn, PERSON_SESSION } from '@koala/engine-core/child-env';
import { execForModel } from '@koala/engine-core/model-exec';
import {
  capabilitiesOf,
  scopedPath,
  type DirEntry,
  type EnvironmentDriver,
  type EnvironmentHandle,
  type EnvironmentScope,
  type EnvironmentSpec,
  type ExecRequest,
  type ExecResult,
} from '@koala/engine-core';
import { confined, type Confined } from './confinement.js';
import { containedPath, holdsNoneHidden, notHidden, readContained, removablePath, writeContained } from './workspace-path.js';

export interface LocalFsDriverOptions {
  rootDir: string;
  deviceId: string;
  hides: () => Promise<readonly string[]>;
  scope?: EnvironmentScope | undefined;
  languages?: string[] | undefined;
  shell?: string | undefined;
  confined?: Confined | undefined;
}

export function createLocalFsDriver(options: LocalFsDriverOptions): EnvironmentDriver {
  const spec: EnvironmentSpec = {
    kind: 'machine',
    lifecycle: 'persistent',
    ...(options.languages ? { languages: [...options.languages] } : {}),
    egress: true,
  };

  const handle: EnvironmentHandle = {
    id: `machine:${options.deviceId}`,
    spec,
    capabilities: capabilitiesOf(spec),
    ...(options.scope ? { scope: options.scope } : {}),
    approval: 'none',
  };

  const absolute = (requested: string): string =>
    path.resolve(options.rootDir, scopedPath(options.scope, requested));

  const workspace = (): string => path.resolve(options.rootDir, scopedPath(options.scope, '.'));

  const workingDir = (requested?: string): string => (requested ? absolute(requested) : workspace());

  const contained = async (requested: string): Promise<string> => notHidden(await containedPath(workspace(), absolute(requested), requested), requested, await options.hides());

  return {
    handle: () => handle,

    async exec({ cwd, ...request }: ExecRequest): Promise<ExecResult> {
      return execForModel({
        streams: (options.confined ?? confined)({ workspace: workspace(), within: path.resolve(options.rootDir), hides: await options.hides() }),
        shell: [options.shell ?? '/bin/bash', '-lc'],
        cwd: workingDir(cwd),
        env: passedOn(PERSON_SESSION),
      }, request);
    },

    async readFile(requested: string): Promise<string> {
      return readContained(await contained(requested));
    },

    async writeFile(requested: string, content: string): Promise<void> {
      await writeContained(await contained(requested), content);
    },

    async listDir(requested: string): Promise<DirEntry[]> {
      const entries = await fs.readdir(await contained(requested), { withFileTypes: true });
      return entries
        .filter((entry) => entry.name !== '.git')
        .map((entry) => ({ name: entry.name, type: entry.isDirectory() ? 'dir' as const : 'file' as const }));
    },

    async deleteFile(requested: string): Promise<void> {
      await fs.rm(holdsNoneHidden(await removablePath(workspace(), absolute(requested), requested), requested, await options.hides()), { recursive: true, force: true });
    },
  };
}
