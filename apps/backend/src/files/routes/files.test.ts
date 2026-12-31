import { Readable } from 'node:stream';
import { Router } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { COLLABORATOR_ROLE } from '../../platform/lib/permissions.js';
import { containing } from '../../platform/lib/test-matchers.js';
import type { ProjectMetadata } from '../../platform/lib/types.js';
import { TEST_USER, type HarnessUser } from '../../platform/routes/test-harness.js';
import { projectsOnly } from '../../platform/middleware/projects-only.js';
import { COLLABORATOR_REACHES, projectReachIn } from '../../projects/index.js';
import { routesInProcess } from '../../platform/testing/routes.js';
import { equalTo } from '../../platform/testing/matchers.js';
import { DROP_TYPE, dropBody } from '../lib/drops.js';
import type { FileShare } from '../lib/file-shares.js';
import type { FileService } from '../services/FileService.js';
import { filesRouter, FILE_TYPE_HEADER, shareRouter, type FilesRouterDeps } from './files.js';

const project = { id: 'p1', name: 'Shop', ownerId: TEST_USER.id, roles: [COLLABORATOR_ROLE] } as unknown as ProjectMetadata;
const inProject = equalTo({ kind: 'project' as const, project });
const mine = equalTo({ kind: 'person' as const });
const inChat = equalTo({ kind: 'conversation' as const, conversationId: 'c1' });
const inChannel = equalTo({ kind: 'conversation' as const, conversationId: 'channel-p1', projectId: 'p1' });

const annsShop = { id: 'p-ann', name: 'Ann\'s shop', ownerId: 'ann', roles: [COLLABORATOR_ROLE] } as unknown as ProjectMetadata;
const annsQuiet = { id: 'p-read', name: 'Read only', ownerId: 'ann', roles: [{ ...COLLABORATOR_ROLE, actions: ['see'] }] } as unknown as ProjectMetadata;
const inAnnsShop =equalTo({ kind: 'project' as const, project: annsShop });

async function setUp(user: HarnessUser = TEST_USER) {
  const files = mock<FileService>();
  const picture = vi.fn<FilesRouterDeps['picture']>();
  const deps = mock<FilesRouterDeps>({ files, picture, projectReach: projectReachIn({ getProjects: async () => [project, annsShop, annsQuiet] }) });
  deps.getOwnedConversation.calledWith('ann', 'channel-read').mockResolvedValue({ id: 'channel-read', projectId: 'p-read' });
  deps.getOwnedConversation.calledWith(TEST_USER.id, 'c1').mockResolvedValue({ id: 'c1' });
  deps.getOwnedConversation.calledWith(TEST_USER.id, 'channel-p1').mockResolvedValue({ id: 'channel-p1', projectId: 'p1' });
  deps.getOwnedConversation.calledWith(TEST_USER.id, 'theirs').mockResolvedValue(undefined);
  deps.getOwnedConversation.calledWith('ann', 'channel-ann').mockResolvedValue({ id: 'channel-ann', projectId: 'p-ann' });
  deps.getOwnedConversation.calledWith('ann', 'private-ann').mockResolvedValue({ id: 'private-ann' });
  const routes = await routesInProcess({ prefix: '/', router: () => filesRouter(deps), user });
  const guarded = () => routesInProcess({ prefix: '/', router: () => Router().use(projectsOnly(COLLABORATOR_REACHES, 'ann')).use('/files', filesRouter(deps)), user });
  return { files, routes, picture, guarded };
}

describe('a project\'s files for someone the owner put on it', () => {
  it('lists, searches and opens them as the owner\'s, and changes none of them', async () => {
    const { files, routes } = await setUp({ id: 'bo', email: 'bo@example.com', collaboratesOn: ['p-ann'] });
    files.list.calledWith('ann', inAnnsShop, '').mockResolvedValue({ ok: true, value: [{ name: 'a.pdf', path: 'a.pdf', type: 'file' }] });
    files.search.calledWith('ann', inAnnsShop, 'a').mockResolvedValue({ ok: true, value: [] });
    files.download.calledWith('ann', inAnnsShop, 'a.pdf').mockResolvedValue({ ok: true, value: { stream: Readable.from(['pdf']), size: 3, contentType: 'application/pdf' } });
    expect((await routes.get('/projects/p-ann/list')).data).toEqual([{ name: 'a.pdf', path: 'a.pdf', type: 'file' }]);
    expect((await routes.get('/projects/p-ann/search?q=a')).data).toEqual([]);
    expect((await routes.get('/projects/p-ann/content?path=a.pdf')).text).toBe('pdf');
    const refusedWrite = { status: 403, data: { error: 'Only the owner can change this project.' } };
    expect(await routes.post('/projects/p-ann/folder', { path: 'x' })).toMatchObject(refusedWrite);
    expect(await routes.delete('/projects/p-ann/content?path=a.pdf')).toMatchObject(refusedWrite);
    expect(await routes.post('/projects/p-ann/move', { from: 'a.pdf', to: 'b.pdf' })).toMatchObject(refusedWrite);
    expect(await routes.post('/projects/p-ann/shares', { path: 'a.pdf', days: 7 })).toMatchObject(refusedWrite);
    expect((await routes.get('/projects/p1/list')).status).toBe(404);
    expect(files.makeFolder).not.toHaveBeenCalled();
    expect(files.remove).not.toHaveBeenCalled();
  });

  it('takes a new file into the project\'s channel folder from them, into the owner\'s room, and writes nowhere else', async () => {
    const { files, routes } = await setUp({ id: 'bo', email: 'bo@example.com', collaboratesOn: ['p-ann'] });
    const kept: string[] = [];
    files.upload.mockImplementation(async (ownerId, scope, path) => {
      kept.push(`${ownerId} ${scope.kind === 'project' ? scope.project.id : scope.kind} ${path}`);
      return path.endsWith('big.bin') ? { ok: false, status: 507, why: 'This needs 9 bytes, and 1 bytes is free', needed: 9, free: 1 } : { ok: true, value: { path, id: 'f1' } };
    });
    const sent = (path: string) => routes.put(`/projects/p-ann/content?path=${path}`, undefined, { raw: Buffer.from('x') });
    expect(await sent('chats/channel-ann/plan.md')).toMatchObject({ status: 201, data: { path: 'chats/channel-ann/plan.md', id: 'f1' } });
    expect(await sent('chats/channel-ann/big.bin')).toMatchObject({ status: 507, data: { error: 'This needs 9 bytes, and 1 bytes is free', needed: 9, free: 1 } });
    const refusedWrite = { status: 403, data: { error: 'Only the owner can change this project.' } };
    expect(await sent('chats/channel-ann/plan.md&replace=1')).toMatchObject(refusedWrite);
    expect(await sent('chats/private-ann/plan.md')).toMatchObject(refusedWrite);
    expect(await sent('docs/plan.md')).toMatchObject(refusedWrite);
    expect(await sent('chats/channel-ann/deeper/plan.md')).toMatchObject(refusedWrite);
    expect((await routes.put('/projects/p1/content?path=chats/channel-p1/plan.md', undefined, { raw: Buffer.from('x') })).status).toBe(404);
    expect(kept).toEqual(['ann p-ann chats/channel-ann/plan.md', 'ann p-ann chats/channel-ann/big.bin']);
  });
});

describe('a picture kept from a link', () => {
  const GIF = Buffer.from('GIF89a......');
  const bo = { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p-ann'] };
  const LINK = 'https://pictures.example.test/party.gif';

  it('goes into a room\'s folder for whoever may write there, fetched by Koala, and is answered with what was kept', async () => {
    const { files, routes, picture } = await setUp(bo);
    picture.mockResolvedValue({ ok: true, bytes: GIF, type: 'image/gif' });
    files.keepPicture.calledWith('ann', inAnnsShop, 'chats/channel-ann/party.gif', equalTo({ bytes: GIF, type: 'image/gif' as const }))
      .mockResolvedValue({ ok: true, value: { id: 'f1', path: 'chats/channel-ann/party (2).gif', size: 12, type: 'image/gif' } });
    expect(await routes.post('/projects/p-ann/fetched', { path: 'chats/channel-ann/party.gif', url: LINK }))
      .toMatchObject({ status: 201, data: { id: 'f1', path: 'chats/channel-ann/party (2).gif', size: 12, type: 'image/gif' } });
    expect(picture.mock.calls.map(([url]) => url)).toEqual([LINK]);
  });

  it('is let through the guard of the owner\'s Koala for someone on the project, and nothing else that writes files is', async () => {
    const { files, picture, guarded } = await setUp(bo);
    picture.mockResolvedValue({ ok: true, bytes: GIF, type: 'image/gif' });
    files.keepPicture.mockResolvedValue({ ok: true, value: { id: 'f1', path: 'chats/channel-ann/party.gif', size: 12, type: 'image/gif' } });
    const koala = await guarded();
    expect((await koala.post('/files/projects/p-ann/fetched', { path: 'chats/channel-ann/party.gif', url: LINK })).status).toBe(201);
    expect((await koala.post('/files/mine/fetched', { path: 'party.gif', url: LINK })).status).toBe(403);
    expect((await koala.post('/files/projects/p-ann/folder', { path: 'x' })).status).toBe(403);
  });

  it('is not fetched for someone who may not write there: outside the project, or with a role that does not write', async () => {
    const outside = await setUp({ id: 'eve', email: 'eve@example.com', collaboratesOn: [] });
    expect((await outside.routes.post('/projects/p-ann/fetched', { path: 'chats/channel-ann/party.gif', url: LINK })).status).toBe(404);
    const reader = await setUp({ id: 'bo', email: 'bo@example.com', collaboratesOn: ['p-read'] });
    expect((await reader.routes.post('/projects/p-read/fetched', { path: 'chats/channel-read/party.gif', url: LINK })).status).toBe(403);
    const writer = await setUp(bo);
    expect((await writer.routes.post('/projects/p-ann/fetched', { path: 'docs/party.gif', url: LINK })).status).toBe(403);
    expect((await writer.routes.post('/projects/p-ann/fetched', { path: 'chats/private-ann/party.gif', url: LINK })).status).toBe(403);
    expect((await writer.routes.post('/conversations/theirs/fetched', { path: 'party.gif', url: LINK })).status).toBe(404);
    for (const tried of [outside, reader, writer]) expect(tried.picture).not.toHaveBeenCalled();
  });

  it('says why it was not kept, and asks for a link', async () => {
    const { files, routes, picture } = await setUp();
    picture.mockResolvedValue({ ok: false, status: 400, why: 'What is at that link is not a picture Koala can show.' });
    expect(await routes.post('/conversations/c1/fetched', { path: 'party.gif', url: LINK })).toMatchObject({ status: 400, data: { error: 'What is at that link is not a picture Koala can show.' } });
    expect(await routes.post('/conversations/c1/fetched', { path: 'party.gif' })).toMatchObject({ status: 400, data: { error: 'a link to a picture is needed' } });
    expect(files.keepPicture).not.toHaveBeenCalled();
  });
});

const refused = (status: 400 | 404 | 409 | 507, why: string) => ({ ok: false as const, status, why });

describe('a gif a person posts, and their own gifs', () => {
  const bo = { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p-ann'] };
  const again = { path: 'chats/channel-ann/party.gif', gif: 'g1' };
  const kept = { id: 'f1', path: 'chats/channel-ann/party.gif', size: 12, type: 'image/gif' as const };

  it('is kept as posted by whoever sent it when it goes into a room, and by nobody when it goes anywhere else', async () => {
    const theirs = await setUp(bo);
    const mineToo = await setUp();
    for (const { files } of [theirs, mineToo]) files.upload.mockResolvedValue({ ok: true, value: { path: 'x', id: 'f1' } });
    const sent = (at: typeof theirs, path: string) => at.routes.put(path, undefined, { raw: Buffer.from('x') });
    await sent(theirs, '/projects/p-ann/content?path=chats/channel-ann/a.gif');
    await sent(mineToo, '/projects/p1/content?path=chats/channel-p1/a.gif');
    await sent(mineToo, '/conversations/c1/content?path=a.gif');
    await sent(mineToo, '/projects/p1/content?path=docs/a.gif');
    await sent(mineToo, '/mine/content?path=a.gif');
    expect([theirs, mineToo].flatMap(({ files }) => files.upload.mock.calls.map((call) => call[6].postedBy))).toEqual(['bo', TEST_USER.id, TEST_USER.id, undefined, undefined]);
  });

  it('are listed, shown, taken off the list and posted again by someone on the project, through the guard of the owner\'s Koala, as their own', async () => {
    const { files, guarded } = await setUp(bo);
    const koala = await guarded();
    const own = { id: 'g1', name: 'party.gif', size: 12, addedAt: 'now' };
    files.ownGifs.calledWith('bo').mockResolvedValue([own]);
    files.downloadById.calledWith('bo', 'g1').mockResolvedValue({ ok: true, value: { stream: Readable.from([Buffer.from('gif')]), size: 3, contentType: 'image/gif', name: 'party.gif' } });
    files.removeOwnGif.calledWith('bo', 'g1').mockResolvedValue({ ok: true, value: { id: 'g1' } });
    files.removeOwnGif.calledWith('bo', 'g2').mockResolvedValue(refused(404, 'That gif is not among yours.'));
    files.postOwnGif.calledWith('ann', inAnnsShop, 'chats/channel-ann/party.gif', 'bo', 'g1').mockResolvedValue({ ok: true, value: kept });
    expect((await koala.get('/files/gifs')).data).toEqual([own]);
    const shown = await koala.get('/files/stored/g1?inline=1');
    expect([shown.headers['content-type'], shown.headers['x-content-type-options'], shown.headers['content-disposition']]).toEqual(['image/gif', 'nosniff', "inline; filename*=UTF-8''party.gif"]);
    expect(await koala.delete('/files/gifs/g1')).toMatchObject({ status: 200, data: { id: 'g1' } });
    expect(await koala.delete('/files/gifs/g2')).toMatchObject({ status: 404, data: { error: 'That gif is not among yours.' } });
    expect(await koala.post('/files/projects/p-ann/gif', again)).toMatchObject({ status: 201, data: kept });
  });

  it('are posted again only where the person may write, and only when one is named', async () => {
    const outside = await setUp({ id: 'eve', email: 'eve@example.com', collaboratesOn: [] });
    expect((await outside.routes.post('/projects/p-ann/gif', again)).status).toBe(404);
    const reader = await setUp({ id: 'bo', email: 'bo@example.com', collaboratesOn: ['p-read'] });
    expect((await reader.routes.post('/projects/p-read/gif', { ...again, path: 'chats/channel-read/party.gif' })).status).toBe(403);
    const writer = await setUp(bo);
    expect((await writer.routes.post('/projects/p-ann/gif', { ...again, path: 'docs/party.gif' })).status).toBe(403);
    expect((await writer.routes.post('/conversations/theirs/gif', { ...again, path: 'party.gif' })).status).toBe(404);
    expect(await writer.routes.post('/projects/p-ann/gif', { path: again.path })).toMatchObject({ status: 400, data: { error: 'which of your gifs is needed' } });
    for (const { files } of [outside, reader, writer]) expect(files.postOwnGif).not.toHaveBeenCalled();
  });
});

describe('/api/files', () => {
  it('lists the person\'s share links and revokes one', async () => {
    const { files, routes } = await setUp();
    const share = { id: 's1', ownerId: TEST_USER.id, path: 'a.pdf' } as FileShare;
    files.shares.calledWith(TEST_USER.id).mockResolvedValue([share]);
    files.unshare.calledWith(TEST_USER.id, 's1').mockResolvedValue({ ok: true, value: { id: 's1' } as never });
    files.unshare.calledWith(TEST_USER.id, 'nope').mockResolvedValue(refused(404, 'There is no such link.'));
    expect((await routes.get('/shares')).data).toEqual([share]);
    expect((await routes.delete('/shares/s1')).status).toBe(200);
    expect((await routes.delete('/shares/nope')).status).toBe(404);
  });

  it('lists a folder of a project or of the person\'s own files, refusing a path that leaves it', async () => {
    const { files, routes } = await setUp();
    const entries = [{ name: 'brief.pdf', path: 'docs/brief.pdf', type: 'file' as const, size: 6 }];
    files.list.calledWith(TEST_USER.id, inProject, 'docs').mockResolvedValue({ ok: true, value: entries });
    files.list.calledWith(TEST_USER.id, mine, '').mockResolvedValue({ ok: true, value: [] });
    expect((await routes.get('/projects/p1/list?dir=docs')).data).toEqual(entries);
    expect((await routes.get('/mine/list')).data).toEqual([]);
    expect((await routes.get('/projects/p1/list?dir=../..')).status).toBe(400);
    expect((await routes.get('/projects/p2/list')).status).toBe(404);
    expect((await routes.get('/everyone/list')).data).toEqual({ error: 'Not found' });
  });

  it('lists a chat\'s files, in its project when it belongs to one, and only for the chat\'s owner', async () => {
    const { files, routes } = await setUp();
    files.list.calledWith(TEST_USER.id, inChat, '').mockResolvedValue({ ok: true, value: [{ name: 'a.png', path: 'a.png', type: 'file' }] });
    files.list.calledWith(TEST_USER.id, inChannel, '').mockResolvedValue({ ok: true, value: [] });
    expect((await routes.get('/conversations/c1/list')).data).toEqual([{ name: 'a.png', path: 'a.png', type: 'file' }]);
    expect((await routes.get('/conversations/channel-p1/list')).data).toEqual([]);
    const theirs = await routes.get('/conversations/theirs/list');
    expect([theirs.status, theirs.data]).toEqual([404, { error: 'Conversation not found' }]);
    expect((await routes.put('/conversations/theirs/content?path=a', undefined, { raw: Buffer.from('x') })).status).toBe(404);
  });

  it('says why a folder cannot be listed', async () => {
    const { files, routes } = await setUp();
    files.list.mockResolvedValue(refused(404, 'docs is not a folder here'));
    const none = await routes.get('/projects/p1/list?dir=docs');
    expect([none.status, none.data]).toEqual([404, { error: 'docs is not a folder here' }]);
  });

  it('finds files by name, answering an empty search for a missing query', async () => {
    const { files, routes } = await setUp();
    files.search.calledWith(TEST_USER.id, inProject, 'brief').mockResolvedValue({ ok: true, value: [{ name: 'brief.pdf', path: 'docs/brief.pdf', type: 'file' }] });
    files.search.calledWith(TEST_USER.id, inProject, '').mockResolvedValue({ ok: true, value: [] });
    expect((await routes.get('/projects/p1/search?q=brief')).data).toEqual([{ name: 'brief.pdf', path: 'docs/brief.pdf', type: 'file' }]);
    expect((await routes.get('/projects/p1/search')).data).toEqual([]);
    expect((await routes.get('/projects/p2/search?q=x')).status).toBe(404);
  });

  it('makes a folder, taking its path from the query or the body', async () => {
    const { files, routes } = await setUp();
    files.makeFolder.calledWith(TEST_USER.id, inProject, 'empty').mockResolvedValue({ ok: true, value: { path: 'empty' } });
    const made = await routes.post('/projects/p1/folder', { path: 'empty' });
    expect([made.status, made.data]).toEqual([201, { path: 'empty' }]);
    expect((await routes.post('/projects/p1/folder?path=empty')).status).toBe(201);
    expect((await routes.post('/projects/p1/folder', { path: '../x' })).status).toBe(400);
    expect((await routes.post('/projects/p2/folder', { path: 'empty' })).status).toBe(404);
  });

  it('shares a file for a day, a week or a month only', async () => {
    const { files, routes } = await setUp();
    const share = { id: 's1', token: 't' } as FileShare;
    files.share.calledWith(TEST_USER.id, inProject, 'docs/brief.pdf', 7).mockResolvedValue({ ok: true, value: share });
    const made = await routes.post('/projects/p1/shares', { path: 'docs/brief.pdf', days: 7 });
    expect([made.status, made.data]).toEqual([201, share]);
    const three = await routes.post('/projects/p1/shares', { path: 'docs/brief.pdf', days: 3 });
    expect(three.status).toBe(400);
    expect(three.data).toEqual({ error: containing('days') });
    expect((await routes.post('/projects/p2/shares', { path: 'a', days: 7 })).status).toBe(404);
  });

  it('stores an upload byte for byte with the type it was sent as, and refuses a path outside the files', async () => {
    const { files, routes } = await setUp();
    const received: { bytes: Buffer; size: number | undefined; type: string }[] = [];
    const replacing: boolean[] = [];
    files.upload.mockImplementation(async (_owner, _scope, path, body, size, type, options) => {
      const parts: Buffer[] = [];
      for await (const part of body) parts.push(Buffer.from(part as Buffer));
      received.push({ bytes: Buffer.concat(parts), size, type });
      replacing.push(options.replace);
      return { ok: true, value: { path, id: `id-${received.length}` } };
    });
    const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
    const stored = await routes.put('/projects/p1/content?path=docs/brief.pdf', undefined, { raw: pdf, headers: { 'content-type': 'application/octet-stream', [FILE_TYPE_HEADER]: 'application/pdf' } });
    expect([stored.status, stored.data]).toEqual([201, { path: 'docs/brief.pdf', id: 'id-1' }]);
    expect(received).toEqual([{ bytes: pdf, size: 6, type: 'application/pdf' }]);
    await routes.put('/mine/content?path=a.bin', undefined, { raw: Buffer.from('a') });
    expect(received[1]?.type).toBe('application/octet-stream');
    await routes.put('/mine/content?path=a.bin&replace=1', undefined, { raw: Buffer.from('a') });
    await routes.put('/mine/content?path=a.bin&replace=yes', undefined, { raw: Buffer.from('a') });
    expect(replacing).toEqual([false, false, true, false]);
    expect((await routes.put('/projects/p1/content?path=../../x', undefined, { raw: Buffer.from('x') })).status).toBe(400);
    expect((await routes.put('/projects/p2/content?path=a', undefined, { raw: Buffer.from('x') })).status).toBe(404);
  });

  it('says why an upload was refused', async () => {
    const { files, routes } = await setUp();
    files.upload.mockResolvedValue(refused(409, 'a.pdf is a folder'));
    const no = await routes.put('/projects/p1/content?path=a.pdf', undefined, { raw: Buffer.from('x') });
    expect([no.status, no.data]).toEqual([409, { error: 'a.pdf is a folder' }]);
    files.upload.mockResolvedValue({ ok: false, status: 409, why: 'a.pdf is already there', exists: true });
    const there = await routes.put('/projects/p1/content?path=a.pdf', undefined, { raw: Buffer.from('x') });
    expect([there.status, there.data]).toEqual([409, { error: 'a.pdf is already there', exists: true }]);
    files.upload.mockResolvedValue({ ok: false, status: 507, why: 'This needs 1 bytes, and 0 bytes is free', needed: 1, free: 0 });
    const full = await routes.put('/projects/p1/content?path=a.pdf', undefined, { raw: Buffer.from('x') });
    expect([full.status, full.data]).toEqual([507, { error: 'This needs 1 bytes, and 0 bytes is free', needed: 1, free: 0 }]);
  });

  it('says how much room is left for files', async () => {
    const { files, routes } = await setUp();
    files.room.mockResolvedValue({ free: 1234 });
    const room = await routes.get('/room');
    expect([room.status, room.data]).toEqual([200, { free: 1234 }]);
  });

  it('keeps a drop of files in one go, passing on its body and declared length, and answers each file\'s path and id', async () => {
    const { files, routes } = await setUp();
    const drop = dropBody({ dir: 'docs' }, [{ path: 'a.txt', bytes: Buffer.from('a') }]);
    const seen: { bytes: Buffer; declared: number | undefined }[] = [];
    files.drop.mockImplementation(async (_owner, _scope, body, declared) => {
      const parts: Buffer[] = [];
      for await (const part of body) parts.push(Buffer.from(part as Buffer));
      seen.push({ bytes: Buffer.concat(parts), declared });
      return { ok: true, value: { files: [{ path: 'docs/a.txt', id: 'f1' }] } };
    });
    const kept = await routes.post('/conversations/channel-p1/drop', undefined, { raw: drop, headers: { 'content-type': DROP_TYPE } });
    expect([kept.status, kept.data]).toEqual([201, { files: [{ path: 'docs/a.txt', id: 'f1' }] }]);
    expect(seen).toEqual([{ bytes: drop, declared: drop.length }]);
    expect(files.drop).toHaveBeenCalledWith(TEST_USER.id, inChannel, expect.anything(), drop.length);
  });

  it('says why a drop was refused, naming what is already there, and takes a drop only in its own shape and for the person\'s own place', async () => {
    const { files, routes } = await setUp();
    const drop = dropBody({}, [{ path: 'a.txt', bytes: Buffer.from('a') }]);
    files.drop.mockResolvedValue({ ok: false, status: 409, why: '2 files are already there: a.txt, b.txt', exists: ['a.txt', 'b.txt'] });
    const there = await routes.post('/projects/p1/drop', undefined, { raw: drop, headers: { 'content-type': DROP_TYPE } });
    expect([there.status, there.data]).toEqual([409, { error: '2 files are already there: a.txt, b.txt', exists: ['a.txt', 'b.txt'] }]);
    files.drop.mockResolvedValue({ ok: false, status: 507, why: 'This needs 9 bytes, and 1 bytes is free', needed: 9, free: 1 });
    const full = await routes.post('/mine/drop', undefined, { raw: drop, headers: { 'content-type': DROP_TYPE } });
    expect([full.status, full.data]).toEqual([507, { error: 'This needs 9 bytes, and 1 bytes is free', needed: 9, free: 1 }]);
    const wrong = await routes.post('/mine/drop', undefined, { raw: drop, headers: { 'content-type': 'application/octet-stream' } });
    expect([wrong.status, wrong.data]).toEqual([415, { error: `Send a drop as ${DROP_TYPE}.` }]);
    expect((await routes.post('/projects/p2/drop', undefined, { raw: drop, headers: { 'content-type': DROP_TYPE } })).status).toBe(404);
    expect((await routes.post('/conversations/theirs/drop', undefined, { raw: drop, headers: { 'content-type': DROP_TYPE } })).status).toBe(404);
    expect(files.drop).toHaveBeenCalledTimes(2);
  });

  it('gives back a file of the person\'s by its id, shown when asked, and says when they keep none', async () => {
    const { files, routes } = await setUp();
    files.downloadById.calledWith(TEST_USER.id, 'f1').mockImplementation(async () => ({ ok: true, value: { stream: Readable.from([Buffer.from('png')]), size: 3, contentType: 'image/png', name: 'shot.png' } }));
    files.downloadById.calledWith(TEST_USER.id, 'nope').mockResolvedValue(refused(404, 'You keep no file with that id.'));
    const back = await routes.get('/stored/f1?inline=1');
    expect(back.bytes.toString()).toBe('png');
    expect(back.headers['content-type']).toBe('image/png');
    expect(back.headers['content-disposition']).toBe("inline; filename*=UTF-8''shot.png");
    expect(back.headers['content-length']).toBe('3');
    expect((await routes.get('/stored/f1')).headers['content-disposition']).toBe("attachment; filename*=UTF-8''shot.png");
    const none = await routes.get('/stored/nope');
    expect([none.status, none.data]).toEqual([404, { error: 'You keep no file with that id.' }]);
  });

  it('gives a file back as it was stored, as a download unless asked to show it', async () => {
    const { files, routes } = await setUp();
    const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
    files.download.calledWith(TEST_USER.id, inProject, 'docs/brief.pdf').mockImplementation(async () => ({ ok: true, value: { stream: Readable.from([pdf]), size: pdf.length, contentType: 'application/pdf' } }));
    files.download.calledWith(TEST_USER.id, inProject, 'missing.pdf').mockResolvedValue(refused(404, 'There is no file missing.pdf.'));
    const back = await routes.get('/projects/p1/content?path=docs/brief.pdf');
    expect(back.bytes).toEqual(pdf);
    expect(back.headers['content-type']).toBe('application/pdf');
    expect(back.headers['content-disposition']).toBe("attachment; filename*=UTF-8''brief.pdf");
    expect(back.headers['content-length']).toBe('6');
    const shown = await routes.get('/projects/p1/content?path=docs/brief.pdf&inline=1');
    expect(shown.headers['content-disposition']).toBe("inline; filename*=UTF-8''brief.pdf");
    const gone = await routes.get('/projects/p1/content?path=missing.pdf');
    expect([gone.status, gone.data]).toEqual([404, { error: 'There is no file missing.pdf.' }]);
    expect((await routes.get('/projects/p2/content?path=a')).status).toBe(404);
  });

  it('serves a file of unknown size without a length', async () => {
    const { files, routes } = await setUp();
    files.download.mockImplementation(async () => ({ ok: true, value: { stream: Readable.from([Buffer.from('x')]), contentType: 'text/plain' } }));
    expect((await routes.get('/mine/content?path=a.txt')).headers['content-length']).toBeUndefined();
  });

  it('removes a file and moves one, refusing a path that leaves the files', async () => {
    const { files, routes } = await setUp();
    files.remove.calledWith(TEST_USER.id, inProject, 'old/a.txt').mockResolvedValue({ ok: true, value: { path: 'old/a.txt' } });
    files.move.calledWith(TEST_USER.id, inProject, 'a.txt', 'old/a.txt').mockResolvedValue({ ok: true, value: { path: 'old/a.txt' } });
    expect((await routes.delete('/projects/p1/content?path=old/a.txt')).data).toEqual({ path: 'old/a.txt' });
    expect((await routes.post('/projects/p1/move', { from: 'a.txt', to: 'old/a.txt' })).data).toEqual({ path: 'old/a.txt' });
    expect((await routes.post('/projects/p1/move', { from: '../a.txt', to: 'b' })).status).toBe(400);
    expect((await routes.post('/projects/p1/move', { from: 'a.txt', to: '../b' })).status).toBe(400);
    expect((await routes.delete('/projects/p2/content?path=a')).status).toBe(404);
    expect((await routes.post('/projects/p2/move', { from: 'a', to: 'b' })).status).toBe(404);
  });
});

describe('/api/share', () => {
  const served = (contentType: string, name: string, bytes: Buffer, size?: number) => ({ ok: true as const, value: { stream: Readable.from([bytes]), contentType, name, size } });

  it('opens a shared file signed out, inline, with the policy its type allows', async () => {
    const files = mock<Pick<FileService, 'shared'>>();
    const routes = await routesInProcess({ prefix: '/', router: () => shareRouter({ files }) });
    files.shared.calledWith('good').mockImplementation(async () => served('application/pdf', 'brief.pdf', Buffer.from('%PDF'), 4));
    files.shared.calledWith('page').mockImplementation(async () => served('text/html', 'page.html', Buffer.from('<script>alert(1)</script>')));
    const opened = await routes.get('/good');
    expect(opened.bytes.toString()).toBe('%PDF');
    expect(opened.headers['content-disposition']).toBe("inline; filename*=UTF-8''brief.pdf");
    expect(opened.headers['content-security-policy']).toBe("frame-ancestors 'self'");
    expect(opened.headers['content-length']).toBe('4');
    const page = await routes.get('/page');
    expect(String(page.headers['content-security-policy'])).toContain('sandbox');
    expect(page.headers['content-length']).toBeUndefined();
    const download = await routes.get('/good?download=1');
    expect(download.headers['content-disposition']).toBe("attachment; filename*=UTF-8''brief.pdf");
  });

  it('answers a link that is revoked, expired or unknown in plain text', async () => {
    const files = mock<Pick<FileService, 'shared'>>();
    files.shared.mockResolvedValue(refused(404, 'This link has expired or was revoked.'));
    const routes = await routesInProcess({ prefix: '/', router: () => shareRouter({ files }) });
    const gone = await routes.get('/old');
    expect([gone.status, gone.headers['content-type'], gone.text]).toEqual([404, 'text/plain; charset=utf-8', 'This link has expired or was revoked.']);
  });
});
