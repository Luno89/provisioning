import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { AccessRevocations } from '../../platform/services/AccessRevocations.js';
import type { AccessRevoked } from '../../platform/lib/revocations.js';
import { gifOf } from '../testing/gifs.js';
import { storedFilesTwin } from '../testing/stored-files-twin.js';
import { FileService } from './FileService.js';
import { removeWhatTheyLeft } from './left-behind.js';

const AT = '2026-12-29T10:00:00.000Z';

async function koalaOf(owner: string, signedIn: string[] = []) {
  const twin = storedFilesTwin();
  const files = new FileService({ files: twin.files, shares: twin.records });
  const revocations = new AccessRevocations();
  removeWhatTheyLeft({ files: twin.files, revocations, ownerId: owner, sessions: { browserSessionsOf: async (person) => signedIn.filter((one) => one === person) } });
  const room = { kind: 'project' as const, project: { id: 'p1' } };
  for (const person of ['ann', 'bo', 'cy']) {
    const gif = gifOf({ frames: person.length });
    await files.upload('ann', room, `chats/c1/${person}.gif`, Readable.from([gif]), gif.length, 'image/gif', { replace: false, postedBy: person });
  }
  const left = async () => Promise.all(['ann', 'bo', 'cy'].map(async (person) => (await files.ownGifs(person)).length));
  const posted = async () => { const listed = await files.list('ann', room, 'chats/c1'); return listed.ok ? listed.value.map((file) => file.name) : listed.why; };
  const hear = (event: Partial<AccessRevoked>) => revocations.revoked({ personId: 'bo', because: 'removed-from-project', projectId: 'p1', at: AT, ...event });
  return { left, posted, hear };
}

describe('what someone who leaves a Koala had kept there', () => {
  it('goes with them, and what they posted stays with the rooms, as does everything of anyone else', async () => {
    const koala = await koalaOf('ann');
    expect(await koala.hear({ left: true })).toEqual([]);
    expect(await koala.left()).toEqual([1, 0, 1]);
    expect(await koala.posted()).toEqual(['ann.gif', 'bo.gif', 'cy.gif']);
    await koala.hear({ personId: 'cy', because: 'account-removed' });
    expect(await koala.left()).toEqual([1, 0, 0]);
  });

  it('stays while they are still on something here, signed in again since, or the owner', async () => {
    const koala = await koalaOf('ann', ['cy']);
    await koala.hear({});
    await koala.hear({ personId: 'cy', left: true });
    await koala.hear({ personId: 'ann', because: 'account-removed' });
    expect(await koala.left()).toEqual([1, 1, 1]);
  });
});
