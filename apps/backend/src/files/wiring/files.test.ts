import { Router } from 'express';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { AccessRevocations, DependencyStates } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { routesInProcess } from '../../platform/testing/routes.js';
import { projectReachIn } from '../../projects/index.js';
import { storedFilesFor, wireFiles, type FilesWiringDeps } from './files.js';

const AT = '2026-12-30T10:00:00.000Z';

const wired = async () => {
  const db = memoryDatabase();
  const dependencies = new DependencyStates({ process: 'backend', described: ['mongo', 'minio'], log: () => undefined });
  const files = storedFilesFor({
    db, dependencies, engineTaskQueue: 'engine', dataDir: '/nowhere',
    minio: { endPoint: 'minio.test', port: 9000, useSSL: false, accessKey: 'key', secretKey: 'secret', bucket: 'files' },
    temporal: async () => { throw new Error('nothing here is uploaded or removed'); },
  });
  const tenant = Router();
  wireFiles({ ...mock<FilesWiringDeps>(), db, files, tenant, projectReach: projectReachIn(db.projects), revocations: new AccessRevocations(), ownerId: 'bo' });
  const routes = await routesInProcess({ db, prefix: '/', router: () => tenant, user: { id: 'bo', email: 'bo@example.com' }, claims: { role: 'instance', instanceOwnerId: 'bo' } });
  return { db, files, routes };
};

describe('the files of a chat, on a wired instance', () => {
  it('are listed for the person whose chat it is, from the project when the chat is in one', async () => {
    const { db, files, routes } = await wired();
    await db.projects.saveProject({ id: 'p1', name: 'Shop', ownerId: 'bo', appType: 'gitapp', roles: [], createdAt: AT });
    await db.engine.saveConversation({ id: 'alone', ownerId: 'bo', title: 'alone', messages: [], createdAt: AT, updatedAt: AT });
    await db.engine.saveConversation({ id: 'in-shop', ownerId: 'bo', projectId: 'p1', title: 'in the shop', messages: [], createdAt: AT, updatedAt: AT });
    await files.storedFiles.at('bo', { kind: 'conversation', id: 'alone' }).makeFolder('drafts');
    await files.storedFiles.at('bo', { kind: 'project', id: 'p1' }).makeFolder('chats/in-shop/prices');

    expect(await routes.get('/api/files/conversations/alone/list')).toMatchObject({ status: 200, data: [{ path: 'drafts', type: 'dir' }] });
    expect(await routes.get('/api/files/conversations/in-shop/list')).toMatchObject({ status: 200, data: [{ path: 'prices', type: 'dir' }] });
  });

  it('are refused to anyone else as a chat that is not there', async () => {
    const { db, files, routes } = await wired();
    await db.engine.saveConversation({ id: 'anns', ownerId: 'ann', title: 'hers', messages: [], createdAt: AT, updatedAt: AT });
    await files.storedFiles.at('ann', { kind: 'conversation', id: 'anns' }).makeFolder('drafts');
    expect(await routes.get('/api/files/conversations/anns/list')).toMatchObject({ status: 404, data: { error: 'Conversation not found' } });
  });
});
