import { apiPath } from '@koala/engine-core/url-path';
import { koalaAsked } from '../koalas.js';
import type { CliIo } from '../signed-in.js';
import { ON_A_KOALA, TAKES_A_KOALA, type Answer, type Command } from './command.js';
import { projectNamed } from './projects.js';

interface StoredFile {
  id?: string;
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number;
  modified?: string;
}

const UNITS = [{ name: 'GB', bytes: 1024 ** 3, digits: 2 }, { name: 'MB', bytes: 1024 ** 2, digits: 1 }, { name: 'KB', bytes: 1024, digits: 1 }];

const sizeOf = (bytes: number): string => {
  const unit = UNITS.find((one) => bytes >= one.bytes);
  return unit ? `${(bytes / unit.bytes).toFixed(unit.digits)} ${unit.name}` : `${bytes} B`;
};

const fileLine = ({ path, type, size, modified }: StoredFile): string =>
  `${path}${type === 'dir' ? '/' : ''}${size === undefined ? '' : `  ${sizeOf(size)}`}${modified ? `  changed ${modified}` : ''}`;

export async function files(io: CliIo, asked: { address?: string | undefined; folder?: string | undefined; project?: string | undefined }): Promise<Answer> {
  const { ask } = await koalaAsked(io, asked.address);
  const dir = asked.folder ?? '';
  const held = await ask<StoredFile[]>(asked.project === undefined
    ? apiPath`/files/mine/list?dir=${dir}`
    : apiPath`/files/projects/${(await projectNamed(ask, asked.project)).id}/list?dir=${dir}`);
  return {
    record: held.map(({ id, name, path, type, size, modified }) => ({ id, name, path, type, size, modified })),
    lines: held.length ? held.map(fileLine) : ['Nothing is there.'],
  };
}

export const FILES: readonly Command[] = [
  {
    name: 'files list', takes: `[folder] [--project <project>] ${TAKES_A_KOALA}`, about: 'your own files on a Koala, or a project\'s, in one folder', words: 1,
    options: { ...ON_A_KOALA, project: { type: 'string' } },
    run: (io, given) => files(io, { address: given.text('koala'), folder: given.words[0], project: given.text('project') }),
  },
];
