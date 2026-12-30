import { beforeEach, describe, expect, it } from 'vitest';
import { ConversationNoticeService } from '../../engine/index.js';
import { storedFilesTwin, type StoredFilesTwin } from '../../files/testing/stored-files-twin.js';
import { asPerson, type Claim } from '../../platform/lib/permissions.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import { versionOf } from '../lib/designs.js';
import { projectReachIn } from '../lib/project-reach.js';
import { DesignBook } from '../services/DesignBook.js';
import { DesignService } from '../services/DesignService.js';
import { ANN, annsKoala, answered, at, BO, CY, LEE, signedIn, type AnnsKoala } from '../testing/talk-world.js';
import { designsRouter } from './designs.js';

let db: AnnsKoala['db'];
let app: AnnsKoala['app'];
let twin: StoredFilesTwin;
let book: DesignBook;
let service: DesignService;
let told: string[];
let minute: number;

const NO_APPROVE = 'Your role on this project does not let you approve its designs.';
const OPTIONS = [
  { name: 'Green header', pages: [{ name: 'Sign in', html: '<h1>Green</h1>' }, { name: 'Orders', html: '<h1>Orders</h1>' }] },
  { name: 'White header', pages: [{ name: 'Sign in', html: '<h1>White</h1>' }] },
];

const as = (user: HarnessUser) => signedIn(app, user);
const show = async (extra: Record<string, unknown> = {}, room = 'c1') => {
  const shown = await book.show({ ownerId: 'ann', conversationId: room }, { title: 'Portal colours', leafId: 'l1', options: OPTIONS, ...extra });
  if (!shown.ok) throw new Error(shown.error);
  return shown.design;
};
const refused = async (extra: Record<string, unknown> = {}, room: string | undefined = 'c1') => {
  const shown = await book.show({ ownerId: 'ann', conversationId: room }, { title: 'Portal colours', options: OPTIONS, ...extra });
  return shown.ok ? undefined : shown.error;
};
const noticesIn = async (room: string) => (await db.engine.getConversation('ann', room))?.messages.filter((message) => message.role === 'notice').map((message) => message.content);
const storyIs = async (status: 'pending' | 'running' | 'succeeded') => db.projects.saveLeaf({ id: 'l1', ownerId: 'ann', branchId: 'b1', title: 'Portal', status, createdAt: 't', updatedAt: 't' });

beforeEach(async () => {
  told = [];
  minute = 10;
  let made = 0;
  twin = storedFilesTwin();
  let room: AnnsKoala['room'];
  ({ db, app, room } = await annsKoala((held, reached) => {
    const now = () => at(minute++);
    book = new DesignBook({ store: held.projects, conversation: (ownerId, id) => held.engine.getConversation(ownerId, id), files: twin.files, newId: () => `d${++made}`, now });
    service = new DesignService({
      db: held, book, now,
      notices: new ConversationNoticeService({
        conversations: () => held.engine.getConversations(),
        append: (ownerId, id, message) => held.engine.appendNotice(ownerId, id, message),
        told: (ownerId, id) => { told.push(`notice ${ownerId} ${id}`); },
      }),
      changed: (ownerId) => { told.push(`changed ${ownerId}`); },
    });
    return reached.use('/projects', designsRouter({ designs: service, projectReach: projectReachIn(held.projects) }));
  }));
  await db.projects.saveTree({ id: 't2', ownerId: 'ann', name: 'Garden', type: 'software', projectIds: ['p2'], createdAt: 't', updatedAt: 't' });
  await db.projects.saveBranch({ id: 'b1', ownerId: 'ann', treeId: 't1', title: 'Customer portal', createdAt: 't', updatedAt: 't' });
  await db.projects.saveBranch({ id: 'b2', ownerId: 'ann', treeId: 't2', title: 'Beds', createdAt: 't', updatedAt: 't' });
  await storyIs('pending');
  await db.projects.saveLeaf({ id: 'l2', ownerId: 'ann', branchId: 'b2', title: 'Roses', status: 'pending', createdAt: 't', updatedAt: 't' });
  await room('c1', [], { title: 'Portal talk' });
  await room('c2', [], { projectId: 'p2' });
  await room('mine', [], { projectId: undefined, treeId: 't1' });
  await room('item', [], { kind: 'item', leafId: 'l1' });
});

describe('showing a design in a project', () => {
  it('keeps it on the project with who made it and when, its pages apart from the project\'s files', async () => {
    expect(await show()).toMatchObject({ id: 'd1', projectId: 'p1', conversationId: 'c1', leafId: 'l1', title: 'Portal colours', createdAt: at(10) });
    expect((await db.projects.getDesigns('ann')).map((design) => design.options.map((option) => option.versions.map((version) => [version.by, version.at])))).toEqual([[[[{ kind: 'agent', slug: 'koala' }, at(10)]], [[{ kind: 'agent', slug: 'koala' }, at(10)]]]]);
    expect(await twin.files.at('ann', { kind: 'project', id: 'p1' }).files()).toEqual([]);
    expect((await twin.files.at('ann', { kind: 'design', id: 'p1' }).files()).map((file) => file.contentType)).toEqual(['text/html', 'text/html', 'text/html']);
  });

  it('takes the story of the room it is shown in when none is named', async () => {
    expect((await show({ leafId: undefined }, 'item')).leafId).toBe('l1');
    expect((await show({ leafId: undefined })).leafId).toBeUndefined();
  });

  it('adds a version to the design it is told to, in the room that asked, keeping the earlier one', async () => {
    await show();
    const again = await show({ designId: 'd1', leafId: undefined, options: [{ name: 'White header', pages: [{ name: 'Sign in', html: '<h1>Whiter</h1>' }] }] }, 'item');
    expect(again.options.map((option) => option.versions.length)).toEqual([1, 2]);
    expect([again.leafId, again.conversationId]).toEqual(['l1', 'item']);
    expect(await db.projects.getDesigns('ann')).toHaveLength(1);
  });

  it('is refused outside a project\'s rooms, for another project\'s story or design, and with nothing to show, keeping nothing', async () => {
    expect(await refused({}, 'mine')).toBe('This chat belongs to no project, so no design can be shown in it. Show it in one of the project\'s rooms');
    expect(await refused({}, 'nope')).toBe('This chat belongs to no project, so no design can be shown in it. Show it in one of the project\'s rooms');
    expect(await refused({ leafId: 'l2' })).toBe('no such story in this project: l2');
    expect(await refused({ designId: 'nope' })).toBe('no such design in this project: nope');
    expect(await refused({ options: [] })).toBe('give at least one option, with its pages');
    expect(await db.projects.getDesigns('ann')).toEqual([]);
    const design = await show();
    expect(await refused({ designId: design.id }, 'c2')).toBe('no such design in this project: d1');
  });
});

describe('a design that could not be kept', () => {
  const pages = async () => (await twin.files.at('ann', { kind: 'design', id: 'p1' }).files()).length;

  it('leaves nothing behind and says why, when there is no room for its pages', async () => {
    twin.room.free = 0;
    expect(await refused()).toBe('the design was not kept. This needs 14 bytes, and 0 bytes is free');
    expect(await db.projects.getDesigns('ann')).toEqual([]);
    expect(await pages()).toBe(0);
  });

  it('is said so when the same design changed at the same moment, and only the version kept has pages', async () => {
    await show();
    const one = { designId: 'd1', options: [OPTIONS[1]] };
    const said = await Promise.all([refused(one), refused(one)]);
    expect(said.filter(Boolean)).toEqual(['this design was changed while this version was being kept, so it was not added. Show it again']);
    expect((await db.projects.getDesigns('ann'))[0]?.options[1]?.versions).toHaveLength(2);
    expect(await pages()).toBe(4);
  });
});

describe('reading a project\'s designs', () => {
  it('gives anyone on the project each design with its options, who made them and where it stands, never where its pages are kept', async () => {
    await show();
    const read = await answered(as(LEE).get('/api/projects/p1/designs'));
    expect(read).toEqual({ status: 200, data: { designs: [{
      id: 'd1', title: 'Portal colours', conversationId: 'c1', room: 'c1', roomTitle: 'Portal talk', story: { id: 'l1', title: 'Portal', status: 'pending' }, stands: 'waiting', createdAt: at(10), updatedAt: at(10),
      options: [
        { id: 'o1', name: 'Green header', versions: [{ number: 1, by: 'Koala', at: at(10), pages: ['Sign in', 'Orders'] }] },
        { id: 'o2', name: 'White header', versions: [{ number: 1, by: 'Koala', at: at(10), pages: ['Sign in'] }] },
      ],
    }] } });
    expect(JSON.stringify(read.data)).not.toContain('.html');
  });

  it('gives the pages of one version to anyone on the project, as text for the locked frame', async () => {
    await show();
    expect(await answered(as(LEE).get('/api/projects/p1/designs/d1/pages?option=o1&version=1'))).toEqual({ status: 200, data: { pages: [{ name: 'Sign in', html: '<h1>Green</h1>' }, { name: 'Orders', html: '<h1>Orders</h1>' }] } });
    expect(await answered(as(LEE).get('/api/projects/p1/designs/d1/pages?option=o1&version=2'))).toEqual({ status: 404, data: { error: 'This design has no such version.' } });
    expect(await answered(as(LEE).get('/api/projects/p1/designs/d9/pages?option=o1&version=1'))).toEqual({ status: 404, data: { error: 'There is no such design.' } });
  });

  it('hides them from someone on another project, and another project\'s design from this one', async () => {
    await show();
    await show({ leafId: 'l2' }, 'c2');
    expect((await as(CY).get('/api/projects/p1/designs')).status).toBe(404);
    expect((await as(CY).get('/api/projects/p1/designs/d1/pages?option=o1&version=1')).status).toBe(404);
    expect((await as(BO).get('/api/projects/p1/designs/d3/pages?option=o1&version=1')).status).toBe(404);
    expect(((await as(CY).get('/api/projects/p2/designs')).data as { designs: { title: string }[] }).designs).toHaveLength(1);
  });
});

describe('approving a design', () => {
  const approval = { option: 'o2', version: 1 };

  it('keeps which version, by whom and when, for whoever may approve, and tells the room and every open page', async () => {
    await show();
    expect(await answered(as(BO).post('/api/projects/p1/designs/d1/approval', approval))).toEqual({ status: 200, data: { approved: true } });
    expect((await db.projects.getDesigns('ann'))[0]?.approval).toEqual({ optionId: 'o2', version: 1, by: 'bo', at: at(11) });
    expect(await noticesIn('c1')).toEqual(['bo@example.com approved “Portal colours”, White header. Koala builds “Portal” to it, and the finished page is checked against it.']);
    expect(told).toEqual(['notice ann c1', 'changed ann']);
    const listed = async (user: HarnessUser) => ((await as(user).get('/api/projects/p1/designs')).data as { designs: Record<string, unknown>[] }).designs[0];
    expect(await listed(BO)).toMatchObject({ stands: 'approved', approval: { optionId: 'o2', version: 1, by: 'You', at: at(11), canTakeBack: true } });
    expect(await listed(ANN)).toMatchObject({ approval: { by: 'bo@example.com', canTakeBack: true } });
    expect(await listed(LEE)).toMatchObject({ approval: { by: 'bo@example.com', canTakeBack: false } });
  });

  it('is refused to a role without the ability and hidden from another project, telling nobody', async () => {
    await show();
    expect(await answered(as(LEE).post('/api/projects/p1/designs/d1/approval', approval))).toEqual({ status: 403, data: { error: NO_APPROVE } });
    expect((await as(CY).post('/api/projects/p1/designs/d1/approval', approval)).status).toBe(404);
    expect((await as(BO).post('/api/projects/p1/designs/d9/approval', approval)).status).toBe(404);
    expect((await db.projects.getDesigns('ann'))[0]).not.toHaveProperty('approval');
    expect(told).toEqual([]);
  });

  it('is refused for a version that is not there and for a finished story', async () => {
    await show();
    expect(await answered(as(BO).post('/api/projects/p1/designs/d1/approval', { option: 'o2', version: 9 }))).toEqual({ status: 400, data: { error: 'This design has no such version.' } });
    await storyIs('succeeded');
    expect((await as(BO).post('/api/projects/p1/designs/d1/approval', approval)).status).toBe(409);
    expect(told).toEqual([]);
  });

  it('says so when Koala is already working the story', async () => {
    await show();
    await storyIs('running');
    await as(BO).post('/api/projects/p1/designs/d1/approval', approval);
    expect(await noticesIn('c1')).toEqual(['bo@example.com approved “Portal colours”, White header. Koala has already started “Portal”; what it makes is checked against this design.']);
  });

  it('leaves a story one approved design: approving another takes the place of the first', async () => {
    await show();
    await show({ title: 'Darker' });
    await as(BO).post('/api/projects/p1/designs/d1/approval', approval);
    await as(ANN).post('/api/projects/p1/designs/d3/approval', { option: 'o1', version: 1 });
    expect((await db.projects.getDesigns('ann')).map((design) => design.approval?.by)).toEqual([undefined, 'ann']);
  });
});

describe('taking an approval back', () => {
  const approve = async (user: HarnessUser) => as(user).post('/api/projects/p1/designs/d1/approval', { option: 'o1', version: 1 });

  it('is for whoever approved it or the owner until Koala starts the story, and the room hears', async () => {
    await show();
    await approve(BO);
    expect(await answered(as(BO).delete('/api/projects/p1/designs/d1/approval'))).toEqual({ status: 200, data: { approved: false } });
    expect((await db.projects.getDesigns('ann'))[0]).not.toHaveProperty('approval');
    expect((await noticesIn('c1'))?.at(-1)).toBe('bo@example.com took back the approval of “Portal colours”. It waits for a yes again.');
    await approve(BO);
    expect((await as(ANN).delete('/api/projects/p1/designs/d1/approval')).status).toBe(200);
    expect(told.filter((line) => line.startsWith('changed'))).toHaveLength(4);
  });

  it('is refused to anyone else, to a role without the ability, once the story has started, and hidden from another project', async () => {
    await show();
    await approve(ANN);
    told = [];
    expect(await answered(as(BO).delete('/api/projects/p1/designs/d1/approval'))).toEqual({ status: 403, data: { error: 'Only whoever approved it, or the project’s owner, can take the approval back.' } });
    expect(await answered(as(LEE).delete('/api/projects/p1/designs/d1/approval'))).toEqual({ status: 403, data: { error: NO_APPROVE } });
    expect((await as(CY).delete('/api/projects/p1/designs/d1/approval')).status).toBe(404);
    await storyIs('running');
    expect((await as(ANN).delete('/api/projects/p1/designs/d1/approval')).status).toBe(409);
    expect((await db.projects.getDesigns('ann'))[0]?.approval?.by).toBe('ann');
    expect(told).toEqual([]);
  });
});

describe('changing a design by hand', () => {
  const versions = '/api/projects/p1/designs/d1/versions';
  const greener = { option: 'o1', version: 1, pages: [{ page: 1, html: '<h1 style="color:green">Green</h1>' }] };
  const pagesOf = async (version: number) => (await as(BO).get(`/api/projects/p1/designs/d1/pages?option=o1&version=${version}`)).data;

  it('is a new version by that person, with the pages they left alone, beside Koala\'s, and the room and every open page hear what changed', async () => {
    await show();
    expect(await answered(as(BO).post(versions, greener))).toEqual({ status: 201, data: { version: 2 } });
    const [design] = ((await as(ANN).get('/api/projects/p1/designs')).data as { designs: { options: { versions: unknown[] }[] }[] }).designs;
    expect(design!.options.map((option) => option.versions)).toEqual([
      [{ number: 1, by: 'Koala', at: at(10), pages: ['Sign in', 'Orders'] }, { number: 2, by: 'bo@example.com', at: at(11), pages: ['Sign in', 'Orders'] }],
      [{ number: 1, by: 'Koala', at: at(10), pages: ['Sign in'] }],
    ]);
    expect(await pagesOf(2)).toEqual({ pages: [{ name: 'Sign in', html: '<h1 style="color:green">Green</h1>' }, { name: 'Orders', html: '<h1>Orders</h1>' }] });
    expect(await pagesOf(1)).toEqual({ pages: [{ name: 'Sign in', html: '<h1>Green</h1>' }, { name: 'Orders', html: '<h1>Orders</h1>' }] });
    expect(await noticesIn('c1')).toEqual(['bo@example.com changed “Portal colours”, Green header: Sign in. It is kept as version 2, beside every earlier one.']);
    expect(told).toEqual(['notice ann c1', 'changed ann']);
  });

  it('leaves the approval on the version that was approved', async () => {
    await show();
    await as(BO).post('/api/projects/p1/designs/d1/approval', { option: 'o1', version: 1 });
    expect((await as(BO).post(versions, greener)).status).toBe(201);
    expect((await db.projects.getDesigns('ann'))[0]?.approval).toMatchObject({ optionId: 'o1', version: 1 });
    expect((await book.approvedFor('ann', 'l1'))?.pages[0]?.html).toBe('<h1>Green</h1>');
  });

  it('is refused to a role that may not write, and hidden from another project, keeping and telling nothing', async () => {
    await show();
    const project = (await db.projects.getProjects()).find(({ id }) => id === 'p1')!;
    await db.projects.saveProjectInfo({ id: 'p1', roles: project.roles!.map((role) => ({ ...role, actions: ['see-builds' as const] })) });
    expect(await answered(as(BO).post(versions, greener))).toEqual({ status: 403, data: { error: 'Your role on this project does not let you write in it.' } });
    expect((await as(CY).post(versions, greener)).status).toBe(404);
    expect((await as(ANN).post('/api/projects/p1/designs/d9/versions', greener)).status).toBe(404);
    expect((await db.projects.getDesigns('ann'))[0]?.options[0]?.versions).toHaveLength(1);
    expect(told).toEqual([]);
  });

  it('is refused for a version or a page that is not there, with nothing changed, for a page too long, and once its story is over', async () => {
    await show();
    const error = async (body: Record<string, unknown>) => (await answered(as(BO).post(versions, { ...greener, ...body })));
    expect(await error({ version: 9 })).toEqual({ status: 400, data: { error: 'This design has no such version.' } });
    expect(await error({ pages: [{ page: 3, html: '<p>x</p>' }] })).toEqual({ status: 400, data: { error: 'Version 1 has no page 3.' } });
    expect(await error({ pages: [{ page: 1 }] })).toEqual({ status: 400, data: { error: 'Page 1 came without its html.' } });
    expect(await error({ pages: [] })).toEqual({ status: 400, data: { error: 'No page was changed, so there is no new version to keep.' } });
    expect(await error({ pages: [{ page: 1, html: '<h1>Green</h1>' }] })).toEqual({ status: 400, data: { error: 'No page was changed, so there is no new version to keep.' } });
    expect(await error({ pages: [{ page: 1, html: 'x'.repeat(500_001) }] })).toEqual({ status: 400, data: { error: 'Sign in is over 500000 characters.' } });
    await storyIs('succeeded');
    expect(await error({})).toEqual({ status: 409, data: { error: 'The story this design was made for is over, so nothing would be built to a new version.' } });
    expect(told).toEqual([]);
  });

  it('says why when it could not be kept, or when the design changed at the same moment', async () => {
    const looked = versionOf(await show(), { optionId: 'o1', version: 1 })!;
    expect((await as(BO).post(versions, greener)).status).toBe(201);
    expect(await book.change('ann', looked, new Map([[looked.version.pages[0]!.path, '<h1>Mine</h1>']]))).toEqual({ ok: false, status: 409, error: 'Someone changed this design while your version was being kept, so it was not added. Save it again.' });
    expect((await twin.files.at('ann', { kind: 'design', id: 'p1' }).files())).toHaveLength(5);
    twin.room.free = 0;
    expect((await answered(as(BO).post(versions, greener)))).toMatchObject({ status: 409, data: { error: expect.stringMatching(/^Your version was not kept\. This needs .* bytes/) as string } });
    expect((await db.projects.getDesigns('ann'))[0]?.options[0]?.versions).toHaveLength(2);
  });
});

describe('the designs that wait for someone\'s yes', () => {
  const waiting = async ({ id, collaboratesOn = [] }: HarnessUser) =>
    service.waiting({ ...asPerson(id), claims: [{ role: 'person' }, ...collaboratesOn.map((on): Claim => ({ role: 'collaborator', ...(typeof on === 'string' ? { project: on } : on) }))] });

  it('are those of the projects they may approve on, until one is approved or its story is over', async () => {
    await show();
    await show({ leafId: 'l2', title: 'Beds' }, 'c2');
    const portal = { designId: 'd1', title: 'Portal colours', projectId: 'p1', project: 'Shop', room: 'c1', roomTitle: 'Portal talk', since: at(10) };
    expect(await waiting(ANN)).toEqual([portal, { designId: 'd3', title: 'Beds', projectId: 'p2', project: 'Garden', room: 'c2', roomTitle: 'c2', since: at(11) }]);
    expect(await waiting(BO)).toEqual([portal]);
    expect(await waiting(LEE)).toEqual([]);
    await as(BO).post('/api/projects/p1/designs/d1/approval', { option: 'o1', version: 1 });
    expect(await waiting(BO)).toEqual([]);
  });
});

describe('the design a story is built to', () => {
  it('is the approved version with its pages, and nothing before an approval', async () => {
    await show();
    expect(await book.approvedFor('ann', 'l1')).toBeUndefined();
    await as(BO).post('/api/projects/p1/designs/d1/approval', { option: 'o1', version: 1 });
    expect(await book.approvedFor('ann', 'l1')).toEqual({ title: 'Portal colours', option: 'Green header', pages: [{ name: 'Sign in', html: '<h1>Green</h1>' }, { name: 'Orders', html: '<h1>Orders</h1>' }] });  });
});
