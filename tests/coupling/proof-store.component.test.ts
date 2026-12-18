import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { statOf, thisProcess } from '@koala/environments/run';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { stagedFolders } from './proof-store.js';
import { writeRan } from './ran-record.js';
import { runTag } from './staged.js';

const aPlace = freshPlaces('koala-staged-owner-');

const aRunOf = (place: string, owner: { pid: number; started: string }): string => {
  const folder = join(place, runTag(owner));
  mkdirSync(folder);
  writeRan(join(folder, 'a.json'), { testFile: 'a.test.ts', files: {}, hashes: {} });
  return folder;
};

describe('whether a staged run that has not said it ended is still going, by its process', () => {
  it('is going while its process runs, and once that process is killed is never ended, naming the process', async () => {
    const place = aPlace();
    const child = here.start({ command: process.execPath, args: ['-e', 'setInterval(() => undefined, 2147483647)'] });
    const pid = child.pid!;
    let folder: string;
    try {
      const stat = await statOf(pid);
      folder = aRunOf(place, { pid, started: stat!.started });

      expect(stagedFolders(place)).toEqual({ ended: [], going: [folder], neverEnded: [] });
    } finally {
      child.stop('SIGKILL');
      await child.exited;
    }

    expect(stagedFolders(place)).toEqual({ ended: [], going: [], neverEnded: [{ folder, pid }] });
  });

  it('is never ended when its pid now belongs to a process that started at another moment', () => {
    const place = aPlace();
    const me = thisProcess();
    const folder = aRunOf(place, { pid: me.pid, started: `${me.started}0` });

    expect(stagedFolders(place)).toEqual({ ended: [], going: [], neverEnded: [{ folder, pid: me.pid }] });
  });

  it('is going while the process that names it runs', () => {
    const place = aPlace();
    const folder = aRunOf(place, thisProcess());

    expect(stagedFolders(place)).toEqual({ ended: [], going: [folder], neverEnded: [] });
  });
});
