import { describe, expect, it } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { storedFilesTwin } from '../../files/testing/stored-files-twin.js';
import { designBookFor, type DesignFiles } from './DesignBook.js';

const ASKED = { title: 'Portal', options: [{ name: 'Calm', pages: [{ name: 'home', html: '<h1>Welcome</h1>' }] }] };

async function bookWith(files: DesignFiles) {
  const db = memoryDatabase();
  await db.engine.saveConversation({ id: 'channel-p1', ownerId: 'ann', title: '# general', kind: 'channel', projectId: 'p1', messages: [], createdAt: 'then', updatedAt: 'then' });
  return { db, book: designBookFor(db, files) };
}

describe('the design book each process keeps designs in', () => {
  it('finds the project of the room a design is shown in, and keeps the design with its pages there', async () => {
    const { db, book } = await bookWith(storedFilesTwin().files);
    const shown = await book.show({ ownerId: 'ann', conversationId: 'channel-p1' }, ASKED);
    if (!shown.ok) throw new Error(shown.error);
    const [design] = await db.projects.getDesigns('ann');
    expect(design).toMatchObject({ id: shown.design.id, projectId: 'p1', conversationId: 'channel-p1', title: 'Portal' });
    expect(await book.pagesOf(design!, design!.options[0]!.versions[0]!)).toEqual([{ name: 'home', html: '<h1>Welcome</h1>' }]);
  });

  it('shows none in a room of another person', async () => {
    const { db, book } = await bookWith(storedFilesTwin().files);
    expect(await book.show({ ownerId: 'bo', conversationId: 'channel-p1' }, ASKED)).toMatchObject({ ok: false });
    expect(await db.projects.getDesigns('bo')).toEqual([]);
  });

  it('says why and keeps no design where a process keeps no pages', async () => {
    const { db, book } = await bookWith({ none: 'root keeps no project files' });
    await expect(book.show({ ownerId: 'ann', conversationId: 'channel-p1' }, ASKED)).rejects.toThrow('a design\'s pages are not kept here: root keeps no project files');
    expect(await db.projects.getDesigns('ann')).toEqual([]);
  });
});
