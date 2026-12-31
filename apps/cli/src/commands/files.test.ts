import { beforeEach, describe, expect, it } from 'vitest';
import { saveCliConfig } from '../cli-config.js';
import { koalaWorld, onOwn, SIGN_IN } from '../testing/koala-world.js';

const world = koalaWorld();
const { answers, asked, koala, said, warned } = world;

const modified = '2026-12-30T09:00:00.000Z';

describe('koala files list', () => {
  beforeEach(async () => {
    await saveCliConfig(world.folder, SIGN_IN);
    answers[onOwn('/projects')] = [{ id: 'p1', name: 'Shop', can: ['see'] }, { id: 'p/2', name: 'Blog', can: ['see'] }, { id: 'p3', name: 'Blog', can: ['see'] }];
  });

  it('lists the person\'s own files, folders marked, with each one\'s size and when it changed', async () => {
    answers[onOwn('/files/mine/list')] = [
      { name: 'docs', path: 'docs', type: 'dir' },
      ...[0, 1023, 1536, 5 * 1024 ** 2, 3 * 1024 ** 3].map((size, at) => ({ id: `f${at}`, name: `${at}.bin`, path: `${at}.bin`, type: 'file', size, modified })),
    ];
    expect(await koala('files', 'list')).toBe(0);
    expect(asked.at(-1)).toBe(`GET ${onOwn('/files/mine/list')}?dir=`);
    expect(said).toEqual(['docs/', ...['0 B', '1023 B', '1.5 KB', '5.0 MB', '3.00 GB'].map((size, at) => `${at}.bin  ${size}  changed ${modified}`)]);
    said.length = 0;
    expect(await koala('files', 'list', '--json')).toBe(0);
    expect((JSON.parse(said.join('\n')) as unknown[]).slice(0, 2)).toEqual([{ name: 'docs', path: 'docs', type: 'dir' }, { id: 'f0', name: '0.bin', path: '0.bin', type: 'file', size: 0, modified }]);
  });

  it('lists a folder, whatever is in its name', async () => {
    answers[onOwn('/files/mine/list')] = [{ name: 'a.txt', path: 'R&D #1/a.txt', type: 'file', size: 2 }];
    expect(await koala('files', 'list', 'R&D #1')).toBe(0);
    expect(new URL(asked.at(-1)!.slice('GET '.length)).searchParams.get('dir')).toBe('R&D #1');
    expect(said).toEqual(['R&D #1/a.txt  2 B']);
  });

  it.each([['Shop', 'p1'], ['p1', 'p1'], ['p/2', 'p%2F2']])('lists a project\'s files when it is named, %s', async (named, id) => {
    answers[onOwn(`/files/projects/${id}/list`)] = [];
    expect(await koala('files', 'list', '--project', named)).toBe(0);
    expect(asked.at(-1)).toBe(`GET ${onOwn(`/files/projects/${id}/list`)}?dir=`);
    expect(said).toEqual(['Nothing is there.']);
  });

  it('never guesses which project was meant', async () => {
    expect(await koala('files', 'list', '--project', 'Shpo')).toBe(1);
    expect(warned.at(-1)).toBe('you are on no project Shpo there; koala projects list shows the ones you are on');
    expect(await koala('files', 'list', '--project', 'Blog')).toBe(1);
    expect(warned.at(-1)).toBe('2 projects there are named Blog; say which by its id: p/2, p3');
    expect(asked.filter((one) => one.includes('/files/'))).toEqual([]);
  });
});
